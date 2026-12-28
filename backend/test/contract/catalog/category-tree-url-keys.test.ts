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

  describe('a slug the 0.117.0 upgrade replaced (#3087)', () => {
    const former = (base: string): string => `T214T_${stamp}_${base}.html`;

    async function record(categoryId: string, oldSlug: string, served: boolean, switchedOff = false): Promise<void> {
      await sql(
        `insert into "category_upgrade_slug_renames" ("id", "category_id", "old_slug", "new_slug", "reason", "tie", "legacy_redirect", "legacy_redirect_disabled_at", "renamed_at")
         values (?, ?, ?, 'x', 'grammar', false, ?, ?, now())`,
        [randomUUID(), categoryId, oldSlug, served && !switchedOff, switchedOff ? new Date() : null],
      );
    }

    beforeAll(async () => {
      await record(childId, former('drills'), true);
      await record(parentId, former('tools'), true, true);
      await record(parentId, former('never-served'), false);
    });

    afterAll(async () => {
      await sql(`delete from "category_upgrade_slug_renames" where "category_id" in (?, ?)`, [parentId, childId]);
    });

    it('is named on the tree node the storefront served there, and on no other', async () => {
      const nodes = await tree('en-US');
      expect(find(nodes, childId)!.formerSlugs).toEqual([former('drills')]);
      // Its redirect was switched off: that is about the address, not about what a page chose.
      expect(find(nodes, parentId)!.formerSlugs).toEqual([former('tools')]);
      const others = nodes.filter((node) => node.id !== parentId);
      expect(others.every((node) => !('formerSlugs' in node))).toBe(true);
    });

    it('narrows the listing, the product count and the filters as the current slug does', async () => {
      expect(await listed(former('drills'))).toEqual(await listed(k('drills')));
      expect(await listed(former('drills'))).toContain(productSlug);
      expect(await listed(former('tools'))).toContain(productSlug);
      expect(await listed(former('never-served'))).toEqual([]);
      expect(await listed(former('drills').toLowerCase())).toEqual([]);
      const count = await h.app.inject({
        method: 'GET',
        url: `/api/v1/catalog/product-count?filter[category]=${encodeURIComponent(former('drills'))}`,
        headers: { 'x-sales-channel': web.code },
      });
      expect(count.json()).toEqual({ totalItems: 1 });
    });

    it('is on the admin list and narrows the admin product list', async () => {
      const list = await h.app.inject({ method: 'GET', url: '/api/v1/admin/catalog/categories', ...ADMIN });
      const rows = (list.json() as { data: Array<{ id: string; formerSlugs?: string[] }> }).data;
      expect(rows.find((row) => row.id === childId)!.formerSlugs).toEqual([former('drills')]);
      const products = await h.app.inject({
        method: 'GET',
        url: `/api/v1/admin/catalog/products?categorySlug=${encodeURIComponent(former('drills'))}`,
        ...ADMIN,
      });
      expect((products.json() as { data: Array<{ slug: string }> }).data.map((p) => p.slug)).toEqual([productSlug]);
    });
  });

  describe('a Global key an operator replaced (#3088)', () => {
    let first: string;
    let second: string;

    const rename = async (id: string, slug: string): Promise<void> => {
      const res = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/catalog/categories/${id}`, ...ADMIN, payload: { slug } });
      expect(res.statusCode, res.body).toBe(200);
    };
    const formerOf = async (id: string): Promise<string[] | undefined> => {
      const list = await h.app.inject({ method: 'GET', url: '/api/v1/admin/catalog/categories', ...ADMIN });
      const row = (list.json() as { data: Array<{ id: string; formerSlugs?: string[] }> }).data.find((r) => r.id === id);
      expect(find(await tree('en-US'), id)?.formerSlugs).toEqual(row?.formerSlugs);
      return row?.formerSlugs;
    };

    beforeAll(async () => {
      first = await create(k('saws'));
      second = await create(k('glue'));
      await sql(`insert into "product_categories" ("product_id", "category_id") values (?, ?)`, [products[0], first]);
    });

    it('still names the category: in the tree, the admin list, the listing and its counts', async () => {
      expect(await formerOf(first)).toBeUndefined();
      await rename(first, k('saws-2'));
      await rename(first, k('saws-3'));
      expect(await formerOf(first)).toEqual([k('saws'), k('saws-2')]);
      for (const slug of [k('saws'), k('saws-2'), k('saws-3')]) expect(await listed(slug)).toEqual([productSlug]);
      const count = await h.app.inject({
        method: 'GET',
        url: `/api/v1/catalog/product-count?filter[category]=${k('saws')}`,
        headers: { 'x-sales-channel': web.code },
      });
      expect(count.json()).toEqual({ totalItems: 1 });
      const inAdmin = await h.app.inject({ method: 'GET', url: `/api/v1/admin/catalog/products?categorySlug=${k('saws')}`, ...ADMIN });
      expect((inAdmin.json() as { data: Array<{ slug: string }> }).data.map((p) => p.slug)).toEqual([productSlug]);
    });

    it('is not a former key of the category that has it again', async () => {
      await rename(first, k('saws'));
      expect(await formerOf(first)).toEqual([k('saws-2'), k('saws-3')]);
    });

    it('means the category that has it now, else the last one that had it', async () => {
      await rename(second, k('saws-2'));
      expect(await formerOf(first)).toEqual([k('saws-3')]);
      expect(await listed(k('saws-2'))).toEqual([]);
      await rename(second, k('glue'));
      expect(await formerOf(first)).toEqual([k('saws-3')]);
      expect(await formerOf(second)).toEqual([k('saws-2')]);
    });

    const remove = async (id: string): Promise<void> => {
      const res = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/catalog/categories/${id}`, ...ADMIN });
      expect(res.statusCode, res.body).toBeLessThan(300);
    };

    it('is no longer the former key of anyone once a new category takes it, also when that one is deleted', async () => {
      const taker = await create(k('saws-3'));
      expect(await listed(k('saws-3'))).toEqual([]);
      expect(await formerOf(first)).toBeUndefined();
      await remove(taker);
      expect(await formerOf(first)).toBeUndefined();
      expect(await listed(k('saws-3'))).toEqual([]);
    });

    it('goes with a deleted category', async () => {
      const gone = await create(k('gone'));
      await sql(`insert into "product_categories" ("product_id", "category_id") values (?, ?)`, [products[0], gone]);
      await rename(gone, k('gone-2'));
      expect(await listed(k('gone'))).toEqual([productSlug]);
      await remove(gone);
      expect(await listed(k('gone'))).toEqual([]);
      expect(await h.em().fork().getConnection().execute(`select 1 from "category_former_slugs" where "category_id" = ?`, [gone])).toEqual([]);
    });

    it('shows no more than the present key does: a switched-off category stays out of the tree and the listing', async () => {
      const hidden = await create(k('hidden'));
      await sql(`insert into "product_categories" ("product_id", "category_id") values (?, ?)`, [products[0], hidden]);
      await rename(hidden, k('hidden-2'));
      expect(await listed(k('hidden'))).toEqual([productSlug]);
      const off = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/catalog/categories/${hidden}`, ...ADMIN, payload: { isActive: false } });
      expect(off.statusCode, off.body).toBe(200);
      expect(find(await tree('en-US'), hidden)).toBeNull();
      expect(await listed(k('hidden'))).toEqual([]);
      expect(await listed(k('hidden-2'))).toEqual([]);
    });

    it('is not an address: the category page answers it as before', async () => {
      const page = await create(k('page'));
      await rename(page, k('page-2'));
      const resolve = (key: string) =>
        h.app.inject({ method: 'GET', url: `/api/v1/catalog/categories/resolve/${key}`, headers: { 'x-sales-channel': web.code, 'accept-language': 'en-US' } });
      expect((await resolve(k('page-2'))).statusCode).toBe(200);
      expect((await resolve(k('page'))).statusCode).toBe(404);
    });

    it('a change that leaves the Global key alone records nothing', async () => {
      const res = await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/catalog/categories/${childId}`,
        ...ADMIN,
        payload: { slug: k('drills'), channelUrlKeys: [{ channelId: web.id, languageCode: 'en-US', key: k('drills-en-2') }] },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(await formerOf(childId)).toBeUndefined();
    });
  });
});
