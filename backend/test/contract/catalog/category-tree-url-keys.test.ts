import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { categoryNodeSchema, productDetailSchema, type CategoryNode } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Feature 214 (T027; `contracts/storefront-api.md` §3; FR-011 – FR-014) — the storefront reads keep
 * `slug` as the Global key and add `urlKey` (the effective key at the request's channel and
 * language): the category tree's nodes and a product detail's `categories[]`. No path travels on the
 * wire — a consumer builds the link with `categoryLogicalPath(urlKey)`. `filter[category]` still
 * narrows by the Global key only.
 */
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };

describe('214 T027 — urlKey on the storefront category reads', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const k = (base: string): string => `t214t-${stamp}-${base}`;
  const categories: string[] = [];
  const channels: string[] = [];
  const products: string[] = [];
  let web: { id: string; code: string };
  let parentId: string;
  let childId: string;
  let productSlug: string;

  async function sql(query: string, params: unknown[] = []): Promise<void> {
    await h.em().fork().getConnection().execute(query, params);
  }

  async function channel(label: string, languages: string[], defaultLanguage: string): Promise<{ id: string; code: string }> {
    const id = randomUUID();
    const code = `t214t-${stamp}-${label}`;
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "prefix_default_language", "active", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, ?, ?::jsonb, '["PLN"]'::jsonb, 'PLN', true, true, now(), now())`,
      [id, code, defaultLanguage, JSON.stringify(languages)],
    );
    channels.push(id);
    return { id, code };
  }

  async function create(slug: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/categories',
      ...ADMIN,
      payload: { name: { 'en-US': slug, 'pl-PL': `${slug} PL` }, slug, ...extra },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json().data as { id: string }).id;
    categories.push(id);
    return id;
  }

  const tree = async (language: string): Promise<CategoryNode[]> => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/categories',
      headers: { 'x-sales-channel': web.code, 'accept-language': language },
    });
    expect(res.statusCode, res.body).toBe(200);
    // The wire shape itself, before the schema strips anything it does not know.
    expect(res.body).not.toContain('"path"');
    return (res.json() as { data: unknown[] }).data.map((node) => categoryNodeSchema.parse(node));
  };

  const find = (nodes: readonly CategoryNode[], id: string): CategoryNode | null => {
    for (const node of nodes) {
      if (node.id === id) return node;
      const below = find(node.children, id);
      if (below) return below;
    }
    return null;
  };

  const listed = async (filter: string): Promise<string[]> => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/products?filter[category]=${encodeURIComponent(filter)}`,
      headers: { 'x-sales-channel': web.code, 'accept-language': 'en-US' },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Array<{ slug: string }> }).data.map((p) => p.slug);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    web = await channel('web', ['pl-PL', 'en-US'], 'pl-PL');
    parentId = await create(k('tools'), { channelUrlKeys: [{ channelId: web.id, key: k('tools-web') }] });
    childId = await create(k('drills'), {
      parentCategoryId: parentId,
      channelUrlKeys: [{ channelId: web.id, languageCode: 'en-US', key: k('drills-en') }],
    });
    const productId = randomUUID();
    productSlug = k('drill-x');
    await sql(
      `insert into "products" ("id", "sku", "slug", "type", "status", "name", "description", "visibility", "allowed_organization_ids", "created_at", "updated_at")
       values (?, ?, ?, 'simple', 'active', '{"en-US":"Drill X"}'::jsonb, null, 'public', '[]'::jsonb, now(), now())`,
      [productId, `T214T-${stamp}`, productSlug],
    );
    products.push(productId);
    await sql(`insert into "sales_channel_products" ("sales_channel_id", "product_id") values (?, ?)`, [web.id, productId]);
    await sql(`insert into "product_categories" ("product_id", "category_id") values (?, ?)`, [productId, childId]);
  });

  afterAll(async () => {
    if (!h) return;
    for (const id of products) {
      await sql(`delete from "product_categories" where "product_id" = ?`, [id]);
      await sql(`delete from "sales_channel_products" where "product_id" = ?`, [id]);
      await sql(`delete from "products" where "id" = ?`, [id]);
    }
    for (const id of [...categories].reverse()) await sql(`delete from "categories" where "id" = ?`, [id]);
    for (const id of channels) await sql(`delete from "sales_channels" where "id" = ?`, [id]);
    await teardownBackendServer(h);
  });

  it('a tree node carries slug = Global key and urlKey = the effective key at (C, L), and no path', async () => {
    const en = await tree('en-US');
    expect(find(en, parentId)).toMatchObject({ slug: k('tools'), urlKey: k('tools-web') });
    expect(find(en, childId)).toMatchObject({ slug: k('drills'), urlKey: k('drills-en') });

    const pl = await tree('pl-PL');
    expect(find(pl, parentId)).toMatchObject({ slug: k('tools'), urlKey: k('tools-web') });
    // No key at pl-PL and no Channel key: the Global key.
    expect(find(pl, childId)).toMatchObject({ slug: k('drills'), urlKey: k('drills') });
  });

  it('a product detail\'s categories[] carry the same slug and urlKey, and no path', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/products/${productSlug}`,
      headers: { 'x-sales-channel': web.code, 'accept-language': 'en-US' },
    });
    expect(res.statusCode, res.body).toBe(200);
    const raw = (res.json() as { data: { categories: unknown[] } }).data;
    expect(raw.categories).toEqual([{ id: childId, name: k('drills'), slug: k('drills'), urlKey: k('drills-en') }]);
    const detail = productDetailSchema.parse(raw);
    expect(detail.categories.map((category) => category.urlKey)).toEqual([k('drills-en')]);
  });

  it('filter[category] narrows by the Global key and not by a narrower key (FR-014)', async () => {
    expect(await listed(k('drills'))).toContain(productSlug);
    expect(await listed(k('tools'))).toContain(productSlug);
    expect(await listed(k('drills-en'))).not.toContain(productSlug);
    expect(await listed(k('tools-web'))).not.toContain(productSlug);
  });
});
