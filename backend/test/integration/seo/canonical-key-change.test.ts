import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { storefrontPageDirectivesResponseSchema } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `specs/220-page-robots-canonical/` T018, SC-004 (identity half): an identity override names its
 * target's **current** address. Product A's canonical override names product B; B's English URL key
 * changes through the catalogue's URL-key write; the storefront directives of A then name B's new
 * English path — nothing stored with A changed. The storefront keeps an answer for its cache window,
 * which is what bounds SC-004; the backend answer is current at once. The path half is T029.
 *
 * A's override is written as a row: a product's directives are saved with the product (PR-2), which
 * this branch does not yet carry.
 */
describe('an identity canonical follows its target key change (220 SC-004)', () => {
  let h: BackendServerHandle;
  const run = randomUUID().slice(0, 8);
  const admin = { b2b_session: 'stub-admin-session' };
  const channel = { id: randomUUID(), code: `ckc-${run}` };
  const productA = randomUUID();
  const productB = randomUUID();

  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);
  const directivesOfA = async (language: string) => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/storefront/seo/directives/product/${productA}?language=${language}`,
      headers: { 'x-sales-channel': channel.code },
    });
    expect(res.statusCode, res.body).toBe(200);
    return storefrontPageDirectivesResponseSchema.parse(res.json()).data;
  };
  const setKey = async (languageCode: string, key: string) => {
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/catalog/products/${productB}/url-keys`,
      cookies: admin,
      payload: { channelKeys: [{ channelId: channel.id, languageCode, key }] },
    });
    expect(res.statusCode, res.body).toBe(200);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, prefix_default_language, created_at, updated_at)
       values (?, ?, '{"en-US":"220"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, false, now(), now())`,
      [channel.id, channel.code],
    );
    for (const [id, slug] of [
      [productA, `ckc-a-${run}`],
      [productB, `ckc-b-${run}`],
    ] as const) {
      await sql(
        `insert into products (id, sku, slug, type, status, name, description, visibility, allowed_organization_ids, created_at, updated_at)
         values (?, ?, ?, 'simple', 'active', 'Drill', null, 'public', '[]'::jsonb, now(), now())`,
        [id, `CKC-${id.slice(0, 8)}`, slug],
      );
      await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel.id, id]);
    }
    await sql(
      `insert into seo_meta_overrides (id, entity_type, entity_id, sales_channel_id, locale, canonical_kind, canonical_entity_type, canonical_entity_id, created_at, updated_at)
       values (?, 'product', ?, null, null, 'entity', 'product', ?, now(), now())`,
      [randomUUID(), productA, productB],
    );
    await h.salesChannels.cache.invalidateAll();
  });

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from seo_meta_overrides where entity_id in (?, ?)`, [productA, productB]);
    await sql(`delete from product_url_keys where product_id in (?, ?)`, [productA, productB]).catch(() => undefined);
    await sql(`delete from sales_channel_products where product_id in (?, ?)`, [productA, productB]);
    await sql(`delete from products where id in (?, ?)`, [productA, productB]);
    await sql(`delete from sales_channels where id = ?`, [channel.id]);
    await h.salesChannels.cache.invalidateAll();
    await teardownBackendServer(h);
  });

  it("names B's new English address after the key change, and keeps the Polish one", async () => {
    await setKey('en-US', `old-drill-${run}`);
    expect((await directivesOfA('en-US')).canonicalPath).toBe(`/en/p/old-drill-${run}`);
    const polishBefore = (await directivesOfA('pl-PL')).canonicalPath;
    expect(polishBefore).toBe(`/p/ckc-b-${run}`);

    await setKey('en-US', `new-drill-${run}`);
    expect((await directivesOfA('en-US')).canonicalPath).toBe(`/en/p/new-drill-${run}`);
    expect((await directivesOfA('pl-PL')).canonicalPath).toBe(polishBefore);
  });
});
