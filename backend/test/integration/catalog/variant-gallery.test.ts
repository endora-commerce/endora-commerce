import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CatalogGalleryPort } from '@endora-commerce/contracts';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/** Issue #377 — an image of a product's gallery shows the variants the operator chose it for. */

const ADMIN = { b2b_session: 'stub-admin-session' };
const PRODUCTS = '/api/v1/admin/catalog/products';
type Rows = Array<Record<string, unknown>>;

describe('the images of a variant [real DB]', () => {
  let h: BackendServerHandle;
  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const sql = (query: string, params: unknown[] = []): Promise<Rows> => h.em().fork().execute(query, params);
  async function call<T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, status = 200): Promise<T> {
    const response = await h.app.inject({ method, url, cookies: ADMIN, ...(payload ? { payload } : {}) });
    expect(response.statusCode, response.body).toBe(status);
    return (response.body === '' ? undefined : (response.json() as { data: T }).data) as T;
  }
  async function product(): Promise<{ id: string; images: string[]; assets: string[]; variants: string[] }> {
    const sku = `VG-${randomUUID().slice(0, 8)}`;
    const { id } = await call<{ id: string }>(
      'POST', PRODUCTS,
      { sku, type: 'configurable', name: sku, description: '', categoryIds: [], attributeValues: {}, visibility: 'public', status: 'active' },
      201,
    );
    const assets: string[] = [];
    const images: string[] = [];
    for (let n = 0; n < 2; n += 1) {
      const assetId = randomUUID();
      await sql(
        `insert into assets (id, kind, filename, mime_type, size_bytes, storage_url, created_at, updated_at)
         values (?, 'image', 'a.png', 'image/png', 1, ?, now(), now())`,
        [assetId, `https://example.test/${assetId}.png`],
      );
      assets.push(assetId);
      images.push((await call<{ id: string }>('POST', `${PRODUCTS}/${id}/gallery`, { assetId }, 201)).id);
    }
    const variants: string[] = [];
    for (const suffix of ['A', 'B']) {
      variants.push((await call<{ id: string }>('POST', `${PRODUCTS}/${id}/variants`, { sku: `${sku}-${suffix}`, variantAttributeValues: {} }, 201)).id);
    }
    return { id, images, assets, variants };
  }
  const choose = (p: { id: string }, image: string, variantIds: string[], status = 204) =>
    call('PUT', `${PRODUCTS}/${p.id}/gallery/${image}/variants`, { variantIds }, status);
  const chosen = async (productId: string): Promise<string[][]> =>
    (await call<Array<{ galleryItemIds: string[] }>>('GET', `${PRODUCTS}/${productId}/variants`)).map(({ galleryItemIds }) => galleryItemIds);
  const entries = (productId: string): Promise<Rows> =>
    sql(`select state_before as before, state_after as after from audit_log_entries where action = 'product.media.update' and object_id = ? order by acted_at, id`, [productId]);

  it('one write chooses an image for many variants, with one audit entry; the same again writes nothing', async () => {
    const p = await product();
    const [image] = p.images as [string, string];
    await choose(p, image, p.variants);
    expect(await chosen(p.id)).toEqual([[image], [image]]);
    await choose(p, image, [...p.variants].reverse());
    await choose(p, image, [p.variants[0]!]);
    expect(await chosen(p.id)).toEqual([[image], []]);
    const all = [...p.variants].sort();
    expect(await entries(p.id)).toMatchObject([
      { before: { galleryItemId: image, variantIds: [] }, after: { galleryItemId: image, variantIds: all } },
      { before: { galleryItemId: image, variantIds: all }, after: { galleryItemId: image, variantIds: [p.variants[0]] } },
    ]);
  });

  it('refuses a variant and an image of another product, and stores nothing', async () => {
    const [p, other] = [await product(), await product()];
    await choose(p, p.images[0]!, [p.variants[0]!, other.variants[0]!], 400);
    await choose(p, other.images[0]!, [p.variants[0]!], 404);
    expect(await chosen(p.id)).toEqual([[], []]);
    expect(await entries(p.id)).toEqual([]);
  });

  it('the shop reads the images of each variant, but not one that is hidden', async () => {
    const p = await product();
    await choose(p, p.images[0]!, [p.variants[0]!]);
    await choose(p, p.images[1]!, p.variants);
    const [channel] = await sql(`select id, code from sales_channels where id = ?`, [await systemDefaultSalesChannelId(h.em())]);
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?) on conflict do nothing`, [channel!['id'], p.id]);
    const read = async () => {
      const response = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/products/${p.id}`, headers: { 'x-sales-channel': String(channel!['code']) } });
      expect(response.statusCode, response.body).toBe(200);
      const { variants } = (response.json() as { data: { variants: Array<{ id: string; galleryItemIds: string[] }> } }).data;
      return Object.fromEntries(variants.map(({ id, galleryItemIds }) => [id, galleryItemIds]));
    };
    expect(await read()).toEqual({ [p.variants[0]!]: [...p.images].sort(), [p.variants[1]!]: [p.images[1]] });
    await sql(`update gallery_items set hidden = true where id = ?`, [p.images[1]]);
    expect(await read()).toEqual({ [p.variants[0]!]: [p.images[0]], [p.variants[1]!]: [] });
  });

  it('a feed reads which variants an image is for', async () => {
    const p = await product();
    await choose(p, p.images[1]!, [p.variants[0]!]);
    const port = h.container.resolve<CatalogGalleryPort>('galleryService');
    expect(await port.listForProducts([p.id], null)).toEqual([
      { productId: p.id, assetId: p.assets[0], position: 0 },
      { productId: p.id, assetId: p.assets[1], position: 1, variantIds: [p.variants[0]] },
    ]);
  });

  it('a deleted image and a deleted variant leave nothing behind, and the entry of the image names its variants', async () => {
    const p = await product();
    await choose(p, p.images[0]!, p.variants);
    await choose(p, p.images[1]!, p.variants);
    await call('DELETE', `${PRODUCTS}/${p.id}/gallery/${p.images[0]}`, undefined, 204);
    const [entry] = await sql(`select state_before as before from audit_log_entries where action = 'gallery_item.delete' and object_id = ?`, [p.images[0]]);
    expect(entry).toMatchObject({ before: { variantIds: [...p.variants].sort() } });
    await call('DELETE', `${PRODUCTS}/${p.id}/variants/${p.variants[0]}`, undefined, 204);
    expect(await sql(`select variant_id, gallery_item_id from product_variant_gallery_items where variant_id = any(?::uuid[])`, [`{${p.variants.join(',')}}`])).toEqual([
      { variant_id: p.variants[1], gallery_item_id: p.images[1] },
    ]);
  });

  it('the variants of a copied product name the images of the copy', async () => {
    const p = await product();
    await choose(p, p.images[1]!, [p.variants[0]!]);
    const copy = await call<{ id: string }>('POST', `${PRODUCTS}/${p.id}/duplicate`, undefined, 201);
    const images = await call<Array<{ id: string }>>('GET', `${PRODUCTS}/${copy.id}/gallery`);
    expect(await chosen(copy.id)).toEqual([[images[1]!.id], []]);
    expect(await chosen(p.id)).toEqual([[p.images[1]], []]);
  });
});
