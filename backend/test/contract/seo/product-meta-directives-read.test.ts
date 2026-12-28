import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scopedFieldViewSchema, seoDirectiveStatusSchema } from '@endora-commerce/contracts';
import { z } from 'zod';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedProductScopesAdmins } from '../../helpers/product-scopes-admins.js';

/**
 * `specs/220-page-robots-canonical/` T035 — `contracts/directives-api.md` §3: the product SEO read
 * (`GET /api/v1/admin/seo/meta/product/:entityId`, `catalog:read`) carries the product's page
 * directives at the editor scope, from `seoProductMetaPort.readDirectivesScoped`:
 *
 * - `directives.scoped.robots` / `.canonical` — each a scoped field view (value and source, as the
 *   metadata fields' views) along C×L → C → G, the canonical as its §1 cell;
 * - `directives.status` — the override's state on the scope's channel(s): every language of every
 *   active channel serving the product at Global, the channel's languages at Channel, the one
 *   language at Channel × language;
 * - the members the read carried before are unchanged.
 */
describe('product SEO read carries the page directives (220 T035)', () => {
  let h: BackendServerHandle;
  const run = randomUUID().slice(0, 8);
  const admin = { cookies: { b2b_session: 'stub-admin-session' } };
  const reader = { cookies: { b2b_session: 'stub-product-scopes-reader-session' } };
  const channelId = randomUUID();
  const productId = randomUUID();
  const targetId = randomUUID();

  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);
  const get = (query: string, as = admin) =>
    h.app.inject({ method: 'GET', url: `/api/v1/admin/seo/meta/product/${productId}${query}`, ...as });

  const viewSchema = scopedFieldViewSchema(z.string());
  const directivesSchema = z.object({
    scoped: z.object({ robots: viewSchema, canonical: viewSchema }).strict(),
    status: z.array(seoDirectiveStatusSchema),
  });

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedProductScopesAdmins(h);
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"220 product"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelId, `dirp-${run}`],
    );
    for (const [id, sku] of [
      [productId, `DIRP-${run}`],
      [targetId, `DIRT-${run}`],
    ] as const) {
      await sql(
        `insert into products (id, sku, slug, type, status, name, description, visibility, allowed_organization_ids, created_at, updated_at)
         values (?, ?, ?, 'simple', 'active', 'Drill', null, 'public', '[]'::jsonb, now(), now())`,
        [id, sku, sku.toLowerCase()],
      );
      await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channelId, id]);
    }
    // Global: noindex, nofollow. Channel: a canonical naming the other product. No language row.
    await sql(
      `insert into seo_meta_overrides (id, entity_type, entity_id, sales_channel_id, locale, robots, created_at, updated_at)
       values (?, 'product', ?, null, null, 'NOINDEX, NOFOLLOW', now(), now())`,
      [randomUUID(), productId],
    );
    await sql(
      `insert into seo_meta_overrides (id, entity_type, entity_id, sales_channel_id, locale, canonical_kind, canonical_entity_type, canonical_entity_id, created_at, updated_at)
       values (?, 'product', ?, ?, null, 'entity', 'product', ?, now(), now())`,
      [randomUUID(), productId, channelId, targetId],
    );
    await h.salesChannels.cache.invalidateAll();
  });

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from seo_meta_overrides where entity_id in (?, ?)`, [productId, targetId]);
    await sql(`delete from sales_channel_products where product_id in (?, ?)`, [productId, targetId]);
    await sql(`delete from products where id in (?, ?)`, [productId, targetId]);
    await sql(`delete from sales_channels where id = ?`, [channelId]);
    await h.salesChannels.cache.invalidateAll();
    await teardownBackendServer(h);
  });

  const own = (status: Array<{ channelId: string; languageCode: string }>) =>
    status
      .filter((element) => element.channelId === channelId)
      .map((element) => element.languageCode)
      .sort();

  it('at Global: the own robots, no canonical, and the status on every language of the serving channel', async () => {
    const res = await get('');
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json().data;
    expect(data).toHaveProperty('scoped');
    expect(data).toHaveProperty('resolved');
    const directives = directivesSchema.parse(data.directives);
    expect(directives.scoped.robots).toMatchObject({ value: 'NOINDEX, NOFOLLOW', source: 'set' });
    expect(directives.scoped.canonical).toMatchObject({ value: null, source: 'absent' });
    expect(own(directives.status)).toEqual(['en-US', 'pl-PL']);
  });

  it('at Channel: the robots inherited from Global, the own canonical as its cell', async () => {
    const directives = directivesSchema.parse((await get(`?channelId=${channelId}`)).json().data.directives);
    expect(directives.scoped.robots).toMatchObject({ value: 'NOINDEX, NOFOLLOW', source: 'inherited_global' });
    expect(directives.scoped.canonical).toMatchObject({ value: `product:${targetId}`, source: 'set' });
    expect(own(directives.status)).toEqual(['en-US', 'pl-PL']);
    for (const element of directives.status.filter((e) => e.channelId === channelId)) expect(element.canonical.state).not.toBe('none');
  });

  it('at Channel × language: both inherited, the status of that language only, on catalog:read', async () => {
    const res = await get(`?channelId=${channelId}&languageCode=pl-PL`, reader);
    expect(res.statusCode, res.body).toBe(200);
    const directives = directivesSchema.parse(res.json().data.directives);
    expect(directives.scoped.robots).toMatchObject({ source: 'inherited_global' });
    expect(directives.scoped.canonical).toMatchObject({
      value: `product:${targetId}`,
      source: 'inherited_channel',
    });
    expect(directives.status.map((element) => [element.channelId, element.languageCode])).toEqual([[channelId, 'pl-PL']]);
  });
});
