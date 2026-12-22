import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { categoryKeyResolutionSchema, type CategoryKeyResolution } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';

/**
 * Feature 214 (T035; research R-13; Constitution XVII; ruling OQ-5 condition 5) — category URL keys
 * with their neighbours switched off:
 *
 * Each module is switched off on both axes — deactivated while the platform offers it, and
 * platform-unavailable:
 *
 * - `seo` off: the resolve's 307 and 308 answers, the legacy spelling's 308 included, are unchanged;
 * - `megamenu` off: a key write succeeds and no menu revalidation is posted;
 * - `search` off: `filter[category]` by the Global key still narrows;
 * - `url_redirects` (composed since spec 213 merged): the legacy 308 answers the same with it on,
 *   installed-and-off (`deactivated`) and platform-unavailable (T054's remainder of T035). What a
 *   key change leaves in its rules is `BT/integration/url_redirects/category-url-key-moves.test.ts`.
 */
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
const AXES: readonly OffStateAxis[] = ['deactivated', 'platform-unavailable'];

describe('214 T035 — category URL keys with seo, megamenu, search or url_redirects off', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const k = (base: string): string => `t214o-${stamp}-${base}`;
  const categories: string[] = [];
  const products: string[] = [];
  let web: { id: string; code: string };
  let drills: string;
  const legacySpelling = `T214O_${stamp}_Drills`;
  const menuPosts: string[][] = [];
  let restoreMenu: (() => void) | undefined;

  async function sql(query: string, params: unknown[] = []): Promise<void> {
    await h.em().fork().getConnection().execute(query, params);
  }

  async function resolve(key: string, language: string): Promise<CategoryKeyResolution> {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/categories/resolve/${encodeURIComponent(key)}?channel=${web.code}&language=${language}`,
      headers: { 'x-sales-channel': web.code },
    });
    expect(res.statusCode, `${key}/${language}: ${res.body}`).toBe(200);
    return categoryKeyResolutionSchema.parse((res.json() as { data: unknown }).data);
  }

  const answers = async (): Promise<CategoryKeyResolution[]> => [
    await resolve(k('drills'), 'en-US'),
    await resolve(k('drills-en'), 'pl-PL'),
    await resolve(legacySpelling, 'en-US'),
    await resolve(k('drills-en'), 'en-US'),
  ];

  beforeAll(async () => {
    h = await setupBackendServer();
    web = { id: randomUUID(), code: `t214o-${stamp}-web` };
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "prefix_default_language", "active", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, true, now(), now())`,
      [web.id, web.code],
    );
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/categories',
      ...ADMIN,
      payload: {
        name: { 'en-US': 'Drills' },
        slug: k('drills'),
        channelUrlKeys: [{ channelId: web.id, languageCode: 'en-US', key: k('drills-en') }],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    drills = (res.json().data as { id: string }).id;
    categories.push(drills);
    await sql(
      `insert into "category_upgrade_slug_renames" ("id", "category_id", "old_slug", "new_slug", "reason", "tie", "legacy_redirect", "renamed_at")
       values (?, ?, ?, ?, 'grammar', false, true, now())`,
      [randomUUID(), drills, legacySpelling, k('drills')],
    );
    const productId = randomUUID();
    await sql(
      `insert into "products" ("id", "sku", "slug", "type", "status", "name", "description", "visibility", "allowed_organization_ids", "created_at", "updated_at")
       values (?, ?, ?, 'simple', 'active', '{"en-US":"Drill"}'::jsonb, null, 'public', '[]'::jsonb, now(), now())`,
      [productId, `T214O-${stamp}`, k('drill-x')],
    );
    products.push(productId);
    await sql(`insert into "sales_channel_products" ("sales_channel_id", "product_id") values (?, ?)`, [web.id, productId]);
    await sql(`insert into "product_categories" ("product_id", "category_id") values (?, ?)`, [productId, drills]);

    const cradle = h.container.cradle as unknown as Record<string, unknown>;
    const revalidator = cradle['megamenuStorefrontRevalidator'] as { revalidate: (tags: string[]) => Promise<void> };
    const original = revalidator.revalidate;
    revalidator.revalidate = async (tags: string[]) => {
      menuPosts.push([...tags]);
    };
    restoreMenu = () => {
      revalidator.revalidate = original;
    };
  });

  afterAll(async () => {
    if (!h) return;
    restoreMenu?.();
    for (const id of products) {
      await sql(`delete from "product_categories" where "product_id" = ?`, [id]);
      await sql(`delete from "sales_channel_products" where "product_id" = ?`, [id]);
      await sql(`delete from "products" where "id" = ?`, [id]);
    }
    for (const id of categories) await sql(`delete from "categories" where "id" = ?`, [id]);
    await sql(`delete from "sales_channels" where "id" = ?`, [web.id]);
    await teardownBackendServer(h);
  });

  it.each(AXES)('seo off (%s): every 307 and 308 answer, the legacy spelling\'s included, is the one seo on gives', async (axis) => {
    const on = await answers();
    expect(on.map((answer) => [answer.kind, answer.kind === 'redirect' ? answer.permanent : null])).toEqual([
      ['redirect', true],
      ['redirect', false],
      ['redirect', true],
      ['category', null],
    ]);
    const off = await withModuleOff('seo', axis, answers);
    expect(off).toEqual(on);
    expect(await answers()).toEqual(on);
  });

  // Spec 213 is composed now: the legacy spelling is catalog's own redirect, so it answers the
  // same with url_redirects on and with it off on either axis.
  it.each(AXES)('url_redirects off (%s): the legacy spelling answers its 308 (ruling OQ-5 condition 5)', async (axis) => {
    const expected = {
      kind: 'redirect',
      key: k('drills'),
      languageCode: 'pl-PL',
      path: `/pl/c/${k('drills')}`,
      permanent: true,
    };
    expect(registryCache.enabledIds()).toContain('url_redirects');
    expect(await resolve(legacySpelling, 'pl-PL')).toEqual(expected);
    await withModuleOff('url_redirects', axis, async () => {
      expect(await resolve(legacySpelling, 'pl-PL')).toEqual(expected);
    });
  });

  it.each(AXES)('megamenu off (%s): a key write succeeds and posts no menu revalidation; on, it posts one', async (axis) => {
    await withModuleOff('megamenu', axis, async () => {
      menuPosts.length = 0;
      const res = await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/catalog/categories/${drills}`,
        ...ADMIN,
        payload: { channelUrlKeys: [{ channelId: web.id, key: k(`drills-web-${axis}`) }] },
      });
      expect(res.statusCode, res.body).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(menuPosts).toEqual([]);
    });
    // The positive control: with megamenu on, the same kind of write drops the menus.
    menuPosts.length = 0;
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/catalog/categories/${drills}`,
      ...ADMIN,
      payload: { channelUrlKeys: [{ channelId: web.id, key: { inherit: true } }] },
    });
    expect(res.statusCode, res.body).toBe(200);
    await expect.poll(() => menuPosts.length).toBeGreaterThan(0);
  });

  it.each(AXES)('search off (%s): filter[category] by the Global key still narrows', async (axis) => {
    const listed = async (): Promise<string[]> => {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/catalog/products?filter[category]=${encodeURIComponent(k('drills'))}`,
        headers: { 'x-sales-channel': web.code },
      });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: Array<{ slug: string }> }).data.map((product) => product.slug);
    };
    expect(await listed()).toEqual([k('drill-x')]);
    expect(await withModuleOff('search', axis, listed)).toEqual([k('drill-x')]);
  });
});
