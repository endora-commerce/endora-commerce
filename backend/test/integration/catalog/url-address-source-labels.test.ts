import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { urlRedirectListResponseSchema, urlRedirectRuleSchema, type UrlAddressSource } from '@endora-commerce/contracts';
import { ensureAdminWithRole } from '../../helpers/admin-search-fixtures.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T159 (product) — a product's name for a URL redirect's entity target
 * (`targetLabel`), from catalog's `product` address source's `labels`: the product's Global name
 * (the name every admin language shows, feature 174), only for an administrator who may read the
 * catalogue (`catalog:read`, the permission the product list needs) and who sees the product under
 * the product visibility rules; never an address. `visibleToAdmin` and `resolveKeys` apply the same
 * rule. With `catalog` unavailable a rule list carries no name.
 */

const BASE = '/api/v1/admin/url-redirects';
const ADMIN = { b2b_session: 'stub-admin-session' };

describe('catalog product names for URL redirects (213 T159)', () => {
  let h: BackendServerHandle;
  let source: UrlAddressSource;
  const tag = randomUUID().slice(0, 8);
  const channelX = randomUUID();
  const ids = { product: randomUUID(), deleted: randomUUID() };
  const reader = randomUUID();
  const outsider = randomUUID();
  const READER_SESSION = `stub-159-catalog-reader-${tag}`;
  const OUTSIDER_SESSION = `stub-159-catalog-outsider-${tag}`;
  const sku = (name: string) => `UR159-${name}-${tag}`.toUpperCase();
  let ruleId: string;
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectCompileQueue: { add: async () => ({}), close: async () => undefined } } });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"213 product names"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelX, `urpl-${tag}`],
    );
    for (const [id, name, deleted] of [
      [ids.product, 'drill', false],
      [ids.deleted, 'gone', true],
    ] as const) {
      await sql(
        `insert into products (id, sku, slug, type, status, name, description, deleted_at, created_at, updated_at)
         values (?, ?, ?, 'simple', 'active', ?, null, ?, now(), now())`,
        [id, sku(name), `${name}-${tag}`, `Cordless drill ${name} ${tag}`, deleted ? new Date() : null],
      );
      await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channelX, id]);
    }
    await ensureAdminWithRole(h, reader, `ur159_catalog_reader_${tag}`, ['url_redirects:read', 'catalog:read']);
    await ensureAdminWithRole(h, outsider, `ur159_catalog_outsider_${tag}`, ['url_redirects:read']);
    ADMIN_COOKIES[READER_SESSION] = { adminUserId: reader };
    ADMIN_COOKIES[OUTSIDER_SESSION] = { adminUserId: outsider };
    source = h.container
      .resolve<{ lookup(type: string): { source: UrlAddressSource } | null }>('urlAddressSourceRegistry')
      .lookup('product')!.source;
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId: channelX, languageCode: 'en-US', matchType: 'exact', source: `/n159-product-${tag}`, target: { kind: 'entity', entityType: 'product', entityId: ids.product } },
    });
    expect(res.statusCode, res.body).toBe(201);
    ruleId = res.json().data.id;
  });

  afterAll(async () => {
    delete ADMIN_COOKIES[READER_SESSION];
    delete ADMIN_COOKIES[OUTSIDER_SESSION];
    if (h) {
      const all = Object.values(ids);
      await sql(`delete from url_redirect_rules where source_display like ?`, [`%${tag}%`]);
      await sql(`delete from sales_channel_products where product_id in (?, ?)`, all);
      await sql(`delete from products where id in (?, ?)`, all);
      await sql(`delete from sales_channels where id = ?`, [channelX]);
      await teardownBackendServer(h);
    }
  });

  it('names a live product only to an administrator who may read the catalogue', async () => {
    expect(source.labels).toBeTypeOf('function');
    const labels = source.labels!.bind(source);
    const name = `Cordless drill drill ${tag}`;
    expect(await labels([ids.product, ids.deleted, randomUUID()], { adminUserId: reader }, 'en-US')).toEqual(new Map([[ids.product, name]]));
    // One Global name, whatever the language asked for.
    expect(await labels([ids.product], { adminUserId: reader }, 'pl-PL')).toEqual(new Map([[ids.product, name]]));
    expect(await labels([ids.product], { adminUserId: null }, 'en-US')).toEqual(new Map([[ids.product, name]]));
    expect((await labels([ids.product], { adminUserId: outsider }, 'en-US')).size).toBe(0);
  });

  it('applies the same read rule to visibility and key resolution', async () => {
    expect(await source.visibleToAdmin([ids.product], { adminUserId: reader })).toEqual(new Set([ids.product]));
    expect((await source.visibleToAdmin([ids.product], { adminUserId: outsider })).size).toBe(0);
    expect(await source.resolveKeys([sku('drill')], { adminUserId: reader })).toEqual(new Map([[sku('drill'), ids.product]]));
    expect((await source.resolveKeys([sku('drill')], { adminUserId: outsider })).size).toBe(0);
  });

  it('gives a rule its product name only for a caller with catalog:read', async () => {
    const single = async (cookies: Record<string, string>) => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ruleId}`, cookies });
      expect(res.statusCode, res.body).toBe(200);
      return urlRedirectRuleSchema.parse(res.json().data);
    };
    expect((await single({ b2b_session: READER_SESSION })).targetLabel).toBe(`Cordless drill drill ${tag}`);
    expect(await single({ b2b_session: OUTSIDER_SESSION })).not.toHaveProperty('targetLabel');
    const row = async (cookies: Record<string, string>) => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules?channelId=${channelX}&q=n159-product-${tag}`, cookies });
      expect(res.statusCode, res.body).toBe(200);
      return urlRedirectListResponseSchema.parse(res.json()).data[0];
    };
    expect((await row({ b2b_session: READER_SESSION }))?.targetLabel).toBe(`Cordless drill drill ${tag}`);
    expect(await row({ b2b_session: OUTSIDER_SESSION })).not.toHaveProperty('targetLabel');
  });

  it('gives no name while catalog is unavailable', async () => {
    const row = await withModuleOff('catalog', 'platform-unavailable', async () => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules?channelId=${channelX}&q=n159-product-${tag}`, cookies: ADMIN });
      expect(res.statusCode, res.body).toBe(200);
      return urlRedirectListResponseSchema.parse(res.json()).data[0];
    });
    expect(row?.id).toBe(ruleId);
    expect(row).not.toHaveProperty('targetLabel');
  });
});
