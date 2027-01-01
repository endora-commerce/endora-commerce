import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * Spec 216 (T007/T008; coordinator ruling 2026-12-23) — the editor save refuses an `ogImageUrl` that
 * carries a user name or password, but only when the save writes `ogImageUrl`. A value already stored
 * like that (written before the rule) never blocks saving the product's other fields: changing only
 * the title, or only the name, succeeds and leaves the stored image URL as it was.
 */
describe('216 — a stored ogImageUrl with credentials does not block other saves', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  const overrides: string[] = [];
  const STORED = 'https://user:pw@cdn.example/x.jpg';

  const storedRow = async (productId: string) =>
    (
      await fx.sql<{ title: string | null; og_image_url: string | null }>(
        `select title, og_image_url from seo_meta_overrides where entity_type = 'product' and entity_id = ? and sales_channel_id is null and locale is null`,
        [productId],
      )
    )[0];

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL']);
  });

  afterAll(async () => {
    if (h) {
      await fx.sql(`delete from seo_meta_overrides where id = any(?::uuid[])`, [`{${overrides.join(',')}}`]);
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  async function productWithStoredCredentials(): Promise<string> {
    const productId = await fx.product({ channels: [channel] });
    const id = randomUUID();
    overrides.push(id);
    await fx.sql(
      `insert into seo_meta_overrides (id, entity_type, entity_id, og_image_url, created_at, updated_at) values (?, 'product', ?, ?, now(), now())`,
      [id, productId, STORED],
    );
    return productId;
  }

  it('saves only the SEO title at Global and keeps the stored image URL', async () => {
    const productId = await productWithStoredCredentials();
    const res = await fx.put(productId, {}, { seo: { title: 'New title' } });
    expect(res.statusCode, res.body).toBe(200);
    expect(await storedRow(productId)).toEqual({ title: 'New title', og_image_url: STORED });
  });

  it('saves only the name and keeps the stored image URL', async () => {
    const productId = await productWithStoredCredentials();
    const res = await fx.put(productId, {}, { name: 'Renamed' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await storedRow(productId))?.og_image_url).toBe(STORED);
  });

  it('refuses writing such an image URL, 400', async () => {
    const productId = await fx.product({ channels: [channel] });
    const res = await fx.put(productId, {}, { seo: { ogImageUrl: STORED } });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });
});
