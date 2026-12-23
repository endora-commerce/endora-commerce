import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seoDirectiveStatusSchema, storefrontPageDirectivesResponseSchema, type SeoDirectiveStatus } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';

/**
 * `specs/220-page-robots-canonical/` T018, SC-004 (identity half): an identity override names its
 * target's **current** address. Product A's canonical override names product B; B's English URL key
 * changes through the catalogue's URL-key write; the storefront directives of A then name B's new
 * English path — nothing stored with A changed. The storefront keeps an answer for its cache window,
 * which is what bounds SC-004; the backend answer is current at once. The path half (T029) is the
 * second suite below.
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

/**
 * `specs/220-page-robots-canonical/` T029, SC-004 (path half; ruling OQ-1): a path override is stored
 * as written and checked at every evaluation. Category X's English row names `/en/p/<key>`, product B's
 * current English address on channel 1: there it is evaluated as B (verified, target B). On channel 2,
 * where no page holds it, it is active and unverified — until B takes the key there, with no new save.
 * After B's English key changes on channel 1 the path is B's former key: `target_redirected`, with
 * `url_redirects` off. The stored value and the audit trail never change.
 */
describe('a path canonical is checked against the page addresses at evaluation (220 T029)', () => {
  let h: BackendServerHandle;
  const run = randomUUID().slice(0, 8);
  const admin = { b2b_session: 'stub-admin-session' };
  const one = { id: randomUUID(), code: `ckp1-${run}` };
  const two = { id: randomUUID(), code: `ckp2-${run}` };
  const categoryX = randomUUID();
  const productB = randomUUID();
  const key = `path-drill-${run}`;
  const path = `/en/p/${key}`;

  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);
  const setKey = async (channelId: string, value: string) => {
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/catalog/products/${productB}/url-keys`,
      cookies: admin,
      payload: { channelKeys: [{ channelId, languageCode: 'en-US', key: value }] },
    });
    expect(res.statusCode, res.body).toBe(200);
  };
  const statusOn = async (channelId: string): Promise<SeoDirectiveStatus | undefined> => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/seo/meta/category/${categoryX}?locale=en-US`, cookies: admin });
    expect(res.statusCode, res.body).toBe(200);
    const status = (res.json().data.directives.status as unknown[]).map((element) => seoDirectiveStatusSchema.parse(element));
    return status.find((element) => element.channelId === channelId);
  };
  const storefrontOf = async (channelCode: string) => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/storefront/seo/directives/category/${categoryX}?language=en-US`,
      headers: { 'x-sales-channel': channelCode },
    });
    expect(res.statusCode, res.body).toBe(200);
    return storefrontPageDirectivesResponseSchema.parse(res.json()).data;
  };
  const stored = async () => sql(`select canonical_kind, canonical_path from seo_meta_overrides where entity_id = ?`, [categoryX]);
  const audited = async () =>
    Number(
      (
        await sql(
          `select count(*)::int as n from audit_log_entries
            where object_id = ? or object_id in (select id::text from seo_meta_overrides where entity_id = ?)`,
          [categoryX, categoryX],
        )
      )[0]?.n ?? 0,
    );
  const productTarget = { entityType: 'product', entityId: productB };

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const channel of [one, two]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, prefix_default_language, created_at, updated_at)
         values (?, ?, '{"en-US":"220"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, false, now(), now())`,
        [channel.id, channel.code],
      );
    }
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, visibility, allowed_organization_ids, created_at, updated_at)
       values (?, ?, ?, 'simple', 'active', 'Drill', null, 'public', '[]'::jsonb, now(), now())`,
      [productB, `CKP-${productB.slice(0, 8)}`, `ckp-b-${run}`],
    );
    await sql(
      `insert into categories (id, name, slug, is_active, parent_category_id, created_at, updated_at)
       values (?, '{"en-US":"Drills"}'::jsonb, ?, true, null, now(), now())`,
      [categoryX, `ckp-x-${run}`],
    );
    for (const channel of [one, two]) {
      await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel.id, productB]);
      await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [channel.id, categoryX]);
    }
    await h.salesChannels.cache.invalidateAll();
    await setKey(one.id, key);
    const saved = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/seo/meta/category/${categoryX}`,
      cookies: admin,
      payload: { locale: 'en-US', canonical: path },
    });
    expect(saved.statusCode, saved.body).toBe(200);
  });

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from seo_meta_overrides where entity_id = ?`, [categoryX]);
    await sql(`delete from product_url_redirects where product_id = ?`, [productB]).catch(() => undefined);
    await sql(`delete from product_url_keys where product_id = ?`, [productB]).catch(() => undefined);
    await sql(`delete from sales_channel_products where product_id = ?`, [productB]);
    await sql(`delete from sales_channel_categories where category_id = ?`, [categoryX]);
    await sql(`delete from products where id = ?`, [productB]);
    await sql(`delete from categories where id = ?`, [categoryX]);
    await sql(`delete from sales_channels where id in (?, ?)`, [one.id, two.id]);
    await h.salesChannels.cache.invalidateAll();
    await teardownBackendServer(h);
  });

  it('is product B on the channel where B holds it, and unverified where no page does — until one takes it', async () => {
    const before = { rows: await stored(), audit: await audited() };
    expect(before.audit).toBeGreaterThan(0);

    expect(await statusOn(one.id)).toMatchObject({ canonical: { state: 'active', path, verified: true, target: productTarget }, excluded: true });
    expect((await storefrontOf(one.code)).canonicalPath).toBe(path);
    expect(await statusOn(two.id)).toMatchObject({ canonical: { state: 'active', path, verified: false, target: null } });

    await setKey(two.id, key);
    expect(await statusOn(two.id)).toMatchObject({ canonical: { state: 'active', path, verified: true, target: productTarget } });

    expect(await stored()).toEqual(before.rows);
    expect(await audited()).toBe(before.audit);
  });

  it("after B's English key changes, the path is B's former key: target_redirected with url_redirects off", async () => {
    const before = { rows: await stored(), audit: await audited() };
    await setKey(one.id, `path-drill-new-${run}`);
    await withModuleOff('url_redirects', 'deactivated', async () => {
      expect(await statusOn(one.id)).toMatchObject({ canonical: { state: 'inactive', reason: 'target_redirected', target: productTarget } });
      expect((await storefrontOf(one.code)).canonicalPath).toBeNull();
    });
    expect(await stored()).toEqual([{ canonical_kind: 'path', canonical_path: path }]);
    expect(await stored()).toEqual(before.rows);
    expect(await audited()).toBe(before.audit);
  });
});
