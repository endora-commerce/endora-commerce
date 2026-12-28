import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  channelUrlLanguages,
  type SitemapEntity,
  type SitemapSource,
  type SitemapSourceChannel,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/217-sitemap-index/contracts/sitemap-sources.md` §2 (T011, T013, T015) — what the built-in
 * sources list, over the database and as their modules registered them: exactly the pages an
 * anonymous visitor may open on the channel, each at its address there, with its owner's own
 * modification time and, for a product, its main image when anyone may fetch it.
 */

const ORG = randomUUID();
const at = (day: number): Date => new Date(Date.UTC(2026, 0, day, 12));
const T0 = at(1);

describe('built-in sitemap sources (217)', () => {
  let h: BackendServerHandle;
  let registry: { get(type: string): SitemapSource | undefined };
  const tag = randomUUID().slice(0, 8);
  const X = randomUUID();
  const Y = randomUUID();
  const empty = randomUUID();
  const facts = { languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: false };
  const channelOf = (id: string): SitemapSourceChannel => ({
    id,
    code: `sms-${id.slice(0, 8)}`,
    defaultLanguage: facts.defaultLanguage,
    languages: channelUrlLanguages(facts).map((l) => ({ languageCode: l.languageCode, prefix: l.prefixed ? l.prefix : null })),
  });
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const s = (name: string) => `${name}-${tag}`;

  async function list(type: string, channelId = X, limit = 2): Promise<SitemapEntity[]> {
    const source = registry.get(type)!;
    const out: SitemapEntity[] = [];
    let after: string | null = null;
    for (let page = 0; page < 200; page += 1) {
      const answer = await source.list(channelOf(channelId), { after, before: null }, limit);
      expect(answer.entities.length).toBeLessThanOrEqual(limit);
      out.push(...answer.entities);
      if (answer.next === null) return out;
      if (after !== null) expect(answer.next > after).toBe(true);
      after = answer.next;
    }
    throw new Error('the source never ended');
  }
  const one = async (type: string, id: string): Promise<SitemapEntity | undefined> => (await list(type)).find((e) => e.entityId === id);
  const paths = (entity: SitemapEntity | undefined) => entity?.entries.map((e) => e.path);
  const modified = async (type: string, id: string) =>
    Object.fromEntries((await one(type, id))!.entries.map((e) => [e.languageCode, e.lastModified?.toISOString()]));

  const product = async (name: string, over: Record<string, unknown> = {}, channels: string[] = [X]): Promise<string> => {
    const id = randomUUID();
    const row: Record<string, unknown> = {
      id, sku: s(`SMS-${name}`).toUpperCase(), slug: s(name), type: 'simple', status: 'active', name, visibility: 'public',
      allowed_organization_ids: '[]', created_at: T0, updated_at: T0, ...over,
    };
    const keys = Object.keys(row);
    await sql(`insert into products (${keys.join(', ')}) values (${keys.map(() => '?').join(', ')})`, Object.values(row));
    for (const channel of channels) await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel, id]);
    return id;
  };
  const category = async (name: string, over: Record<string, unknown> = {}, channels: string[] = [X]): Promise<string> => {
    const id = randomUUID();
    const row: Record<string, unknown> = { id, name: JSON.stringify({ 'en-US': name }), slug: s(name), created_at: T0, updated_at: T0, ...over };
    const keys = Object.keys(row);
    await sql(`insert into categories (${keys.join(', ')}) values (${keys.map(() => '?').join(', ')})`, Object.values(row));
    for (const channel of channels) await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [channel, id]);
    return id;
  };
  const page = async (name: string, over: Record<string, unknown> = {}, languages = ['pl-PL', 'en-US'], channels = [X]): Promise<string> => {
    const id = randomUUID();
    const row: Record<string, unknown> = {
      id, path: s(name), status: 'published', name, slug: s(name), active: true, version: 1, languages: JSON.stringify(languages),
      content: JSON.stringify({ languages: Object.fromEntries(languages.map((l) => [l, { content: [], root: {} }])) }),
      created_at: T0, updated_at: T0, ...over,
    };
    const keys = Object.keys(row);
    await sql(`insert into cms_pages (${keys.join(', ')}) values (${keys.map(() => '?').join(', ')})`, Object.values(row));
    for (const channel of channels) await sql(`insert into cms_page_sales_channels (page_id, sales_channel_id, slug) values (?, ?, ?)`, [id, channel, s(name)]);
    return id;
  };
  const image = async (productId: string, name: string, labels: string[], position: number, over: Record<string, unknown> = {}) => {
    const assetId = randomUUID();
    const row: Record<string, unknown> = {
      id: assetId, kind: 'image', filename: `${name}.jpg`, mime_type: 'image/jpeg', size_bytes: 1, storage_url: `https://cdn.test/${s(name)}.jpg`,
      created_at: T0, updated_at: T0, ...over,
    };
    const keys = Object.keys(row);
    await sql(`insert into assets (${keys.join(', ')}) values (${keys.map(() => '?').join(', ')})`, Object.values(row));
    const itemId = randomUUID();
    await sql(`insert into gallery_items (id, product_id, asset_id, position, created_at, updated_at) values (?, ?, ?, ?, now(), now())`, [itemId, productId, assetId, position]);
    for (const label of labels) await sql(`insert into gallery_item_labels (gallery_item_id, product_id, label) values (?, ?, ?)`, [itemId, productId, label]);
    return itemId;
  };

  const blogPost = async (name: string, over: Record<string, unknown> = {}, languages = ['pl-PL', 'en-US'], channels = [X]): Promise<string> => {
    const id = randomUUID();
    const row: Record<string, unknown> = {
      id, name: JSON.stringify({ 'pl-PL': name }), slug: s(name), active: true, status: 'published', published_at: T0, content: '{}',
      version: 1, created_at: T0, updated_at: T0, ...over,
    };
    const keys = Object.keys(row);
    await sql(`insert into blog_posts (${keys.join(', ')}) values (${keys.map(() => '?').join(', ')})`, Object.values(row));
    for (const language of languages) await sql(`insert into blog_post_languages (blog_post_id, language) values (?, ?)`, [id, language]);
    for (const channel of channels) await sql(`insert into blog_post_sales_channels (blog_post_id, sales_channel_id, slug) values (?, ?, ?)`, [id, channel, s(name)]);
    return id;
  };
  const blogCategory = async (name: string, over: Record<string, unknown> = {}, languages: string[] = [], channels = [X]): Promise<string> => {
    const id = randomUUID();
    const row: Record<string, unknown> = { id, name: JSON.stringify({ 'pl-PL': name }), slug: s(name), enabled: true, version: 1, created_at: T0, updated_at: T0, ...over };
    const keys = Object.keys(row);
    await sql(`insert into blog_categories (${keys.join(', ')}) values (${keys.map(() => '?').join(', ')})`, Object.values(row));
    for (const language of languages) await sql(`insert into blog_category_languages (blog_category_id, language) values (?, ?)`, [id, language]);
    for (const channel of channels) await sql(`insert into blog_category_sales_channels (blog_category_id, sales_channel_id, slug) values (?, ?, ?)`, [id, channel, s(name)]);
    return id;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    registry = h.container.resolve('seoSitemapSourceRegistry') as typeof registry;
    for (const id of [X, Y, empty]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, prefix_default_language, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"217 sources"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, false, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [id, channelOf(id).code],
      );
    }
  });
  afterAll(async () => {
    if (!h) return;
    await teardownBackendServer(h);
  });

  it('names the SEO entity type whose page directives apply to each (spec 220)', () => {
    expect(['products', 'categories', 'cms', 'blog'].map((type) => registry.get(type)?.seoEntityType)).toEqual(['product', 'category', 'cms_page', undefined]);
  });

  describe('products', () => {
    it('lists exactly the products an anonymous visitor may open, per language, in id order', async () => {
      const open = await product('open');
      const keyed = await product('keyed');
      await sql(
        `insert into product_url_keys (id, product_id, sales_channel_id, language_code, key, created_at, updated_at) values (?, ?, ?, 'en-US', ?, ?, ?)`,
        [randomUUID(), keyed, X, s('key-en'), T0, T0],
      );
      const polishOnly = await product('polish-only');
      await sql(
        `insert into product_channel_language_scopes (product_id, sales_channel_id, language_code, status, created_at, updated_at) values (?, ?, 'en-US', 'inactive', ?, ?)`,
        [polishOnly, X, T0, T0],
      );
      const englishOnly = await product('english-only');
      await sql(
        `insert into product_channel_language_scopes (product_id, sales_channel_id, language_code, status, created_at, updated_at) values (?, ?, 'pl-PL', 'inactive', ?, ?)`,
        [englishOnly, X, T0, T0],
      );
      const onHere = await product('on-here', { status: 'inactive' });
      await sql(`insert into product_channel_scopes (product_id, sales_channel_id, status, created_at, updated_at) values (?, ?, 'active', ?, ?)`, [onHere, X, T0, T0]);
      await product('restricted', { visibility: 'organization_restricted', allowed_organization_ids: JSON.stringify([ORG]) });
      await product('allow-listed', { allowed_organization_ids: JSON.stringify([ORG]) });
      await product('signed-in', { visibility: 'logged_in_only' });
      await product('not-yet', { publish_from: new Date(Date.now() + 86_400_000) });
      await product('no-longer', { publish_until: new Date(Date.now() - 86_400_000) });
      await product('archived', { archived_at: T0 });
      await product('deleted', { deleted_at: T0 });
      await product('off', { status: 'inactive' });
      const elsewhere = await product('elsewhere', {}, [Y]);

      const listed = await list('products');
      expect(listed.map((e) => e.entityId)).toEqual([open, keyed, polishOnly, englishOnly, onHere].sort());
      expect(listed.every((e) => e.key === e.entityId)).toBe(true);
      const byId = new Map(listed.map((e) => [e.entityId, e]));
      expect(paths(byId.get(open))).toEqual([`/p/${s('open')}`, `/en/p/${s('open')}`]);
      expect(paths(byId.get(keyed))).toEqual([`/p/${s('keyed')}`, `/en/p/${s('key-en')}`]);
      expect(byId.get(keyed)!.entries.map((e) => e.logicalPath)).toEqual([`/p/${s('keyed')}`, `/p/${s('key-en')}`]);
      expect(paths(byId.get(polishOnly))).toEqual([`/p/${s('polish-only')}`]);
      // As the product page declares it: the unprefixed address of the default language's key.
      expect(byId.get(keyed)!.xDefaultPath).toBe(`/p/${s('keyed')}`);
      // Its default-language address answers 404, so no alternate may name it.
      expect(paths(byId.get(englishOnly))).toEqual([`/en/p/${s('english-only')}`]);
      expect(byId.get(englishOnly)!.xDefaultPath).toBeNull();
      expect((await list('products', Y)).map((e) => e.entityId)).toEqual([elsewhere]);
    });

    it('answers only the keys strictly between `after` and `before`', async () => {
      const all = (await list('products', X, 100)).map((e) => e.key);
      const answer = await registry.get('products')!.list(channelOf(X), { after: all[0]!, before: all[all.length - 1]! }, 100);
      expect(answer.entities.map((e) => e.key)).toEqual(all.slice(1, -1));
      expect(answer.next).toBeNull();
    });

    it('moves lastmod with the product, its channel row, its language row and its effective key row, and nothing else', async () => {
      const id = await product('dated');
      const both = (pl: Date, en: Date) => ({ 'pl-PL': pl.toISOString(), 'en-US': en.toISOString() });
      expect(await modified('products', id)).toEqual(both(T0, T0));
      await sql(`insert into product_channel_language_scopes (product_id, sales_channel_id, language_code, status, created_at, updated_at) values (?, ?, 'en-US', 'active', ?, ?)`, [id, X, T0, at(2)]);
      expect(await modified('products', id)).toEqual(both(T0, at(2)));
      await sql(`insert into product_url_keys (id, product_id, sales_channel_id, language_code, key, created_at, updated_at) values (?, ?, ?, null, ?, ?, ?)`, [randomUUID(), id, X, s('dated-c'), T0, at(3)]);
      expect(await modified('products', id)).toEqual(both(at(3), at(3)));
      await sql(`insert into product_url_keys (id, product_id, sales_channel_id, language_code, key, created_at, updated_at) values (?, ?, ?, 'en-US', ?, ?, ?)`, [randomUUID(), id, X, s('dated-en'), T0, at(1)]);
      // The Channel key is not the effective one in English any more, so its time does not count there.
      expect(await modified('products', id)).toEqual(both(at(3), at(2)));
      await sql(`insert into product_channel_scopes (product_id, sales_channel_id, created_at, updated_at) values (?, ?, ?, ?)`, [id, X, T0, at(4)]);
      expect(await modified('products', id)).toEqual(both(at(4), at(4)));
      await sql(`insert into product_channel_scopes (product_id, sales_channel_id, created_at, updated_at) values (?, ?, ?, ?)`, [id, Y, T0, at(9)]);
      expect(await modified('products', id)).toEqual(both(at(4), at(4)));
      await sql(`update products set updated_at = ? where id = ?`, [at(5), id]);
      expect(await modified('products', id)).toEqual(both(at(5), at(5)));
    });

    it('carries the main image alone, absolute, and none when an anonymous visitor cannot fetch it', async () => {
      const id = await product('pictured');
      await image(id, 'first', [], 0);
      await image(id, 'thumb', ['thumbnail'], 1);
      const base = await image(id, 'base', ['base_image'], 2);
      const images = async (productId: string) => (await one('products', productId))!.entries.map((e) => e.images ?? []);
      expect(await images(id)).toEqual([[`https://cdn.test/${s('base')}.jpg`], [`https://cdn.test/${s('base')}.jpg`]]);
      // Another image holds the role in one language: the page there shows it, and so does the sitemap.
      const other = await image(id, 'english', [], 3);
      await sql(
        `insert into gallery_role_scope_overrides (id, product_id, sales_channel_id, language_code, label, gallery_item_id, created_at, updated_at) values (?, ?, ?, 'en-US', 'base_image', ?, now(), now())`,
        [randomUUID(), id, X, other],
      );
      expect(await images(id)).toEqual([[`https://cdn.test/${s('base')}.jpg`], [`https://cdn.test/${s('english')}.jpg`]]);
      // Private, deleted or without a public address: none, and never the next image instead.
      await sql(`update assets set visibility = 'private' where id = (select asset_id from gallery_items where id = ?)`, [base]);
      expect((await images(id))[0]).toEqual([]);
      const relative = await product('relative');
      await image(relative, 'relative', ['base_image'], 0, { storage_url: '/uploads/relative.jpg' });
      expect(await images(relative)).toEqual([[], []]);
      expect(await images(await product('bare'))).toEqual([[], []]);
    });
  });

  describe('categories', () => {
    it('lists the reachable categories assigned to the channel, at their effective key per language', async () => {
      const root = await category('root');
      const child = await category('child', { parent_category_id: root });
      const keyed = await category('keyed-cat');
      await sql(`insert into category_url_keys (id, category_id, sales_channel_id, language_code, key, created_at, updated_at) values (?, ?, ?, 'en-US', ?, ?, ?)`, [randomUUID(), keyed, X, s('cat-en'), T0, at(3)]);
      const inactive = await category('inactive', { is_active: false });
      await category('under-inactive', { parent_category_id: inactive });
      await category('deleted-cat', { deleted_at: T0 });
      const unassigned = await category('unassigned', {}, []);

      const listed = await list('categories');
      const ours = listed.map((e) => e.entityId);
      expect(ours).toEqual([root, child, keyed].sort());
      expect(ours).not.toContain(unassigned);
      const byId = new Map(listed.map((e) => [e.entityId, e]));
      expect(paths(byId.get(child))).toEqual([`/c/${s('child')}`, `/en/c/${s('child')}`]);
      expect(paths(byId.get(keyed))).toEqual([`/c/${s('keyed-cat')}`, `/en/c/${s('cat-en')}`]);
      expect(byId.get(keyed)!.xDefaultPath).toBe(`/c/${s('keyed-cat')}`);
      expect(await modified('categories', keyed)).toEqual({ 'pl-PL': T0.toISOString(), 'en-US': at(3).toISOString() });
      const middle = await registry.get('categories')!.list(channelOf(X), { after: ours[0]!, before: ours[2]! }, 10);
      expect(middle.entities.map((e) => e.entityId)).toEqual([ours[1]]);
    });

    it('lists every reachable category on a channel with no category assigned (ruling on #2680)', async () => {
      const everywhere = (await list('categories', empty, 100)).map((e) => e.entityId);
      const assigned = (await list('categories')).map((e) => e.entityId);
      expect(everywhere).toEqual(expect.arrayContaining(assigned));
      expect(everywhere.length).toBeGreaterThan(assigned.length);
    });
  });

  describe('cms', () => {
    it('lists published, active pages in the languages they have content in, at their full path, without the home page', async () => {
      const parent = await page('company');
      const child = await page('team', { parent_page_id: parent, parent_path_in_url: true, translations: JSON.stringify({ 'en-US': { slug: s('people') } }) });
      const polish = await page('polish', {}, ['pl-PL']);
      const english = await page('english', {}, ['en-US']);
      const home = await page('home');
      await page('draft', { status: 'draft' });
      await page('inactive-page', { active: false });
      await page('other-channel', {}, ['pl-PL'], [Y]);
      await page('no-content', { content: '{}' });
      await h.settings.adminService.setValueForSubset('homepage_cms_page_slug', [channelOf(X).code], `/${s('home').toUpperCase()}/`, null, {
        kind: 'system',
        id: null,
      } as never);

      const listed = await list('cms');
      expect(listed.map((e) => e.entityId)).toEqual([parent, child, polish, english].sort());
      expect(listed.map((e) => e.entityId)).not.toContain(home);
      const byId = new Map(listed.map((e) => [e.entityId, e]));
      expect(paths(byId.get(child))).toEqual([`/${s('company')}/${s('team')}`, `/en/${s('company')}/${s('people')}`]);
      expect(byId.get(child)!.xDefaultPath).toBe(`/${s('company')}/${s('team')}`);
      expect(paths(byId.get(english))).toEqual([`/en/${s('english')}`]);
      expect(byId.get(english)!.xDefaultPath).toBeNull();
      const ids = [...byId.keys()];
      const middle = await registry.get('cms')!.list(channelOf(X), { after: ids[0]!, before: ids[3]! }, 10);
      expect(middle.entities.map((e) => e.entityId)).toEqual(ids.slice(1, 3));
    });

    it('dates a page by its last edit or its publication, never by a publication still to come', async () => {
      const edited = await page('edited', { published_at: at(2), updated_at: at(5) });
      const published = await page('published', { published_at: at(7), updated_at: at(5) });
      const future = await page('future', { published_at: new Date(Date.now() + 86_400_000), updated_at: at(5) });
      for (const [id, day] of [[edited, 5], [published, 7], [future, 5]] as const) {
        expect(await modified('cms', id)).toEqual({ 'pl-PL': at(day).toISOString(), 'en-US': at(day).toISOString() });
      }
    });
  });

  /** T045 (ruling OQ-8) — what the storefront serves: `blog-storefront-resolver.ts`' own predicates. */
  describe('blog', () => {
    it('lists the index, the enabled categories and the published, active posts of the channel, per language', async () => {
      const post = await blogPost('post', { updated_at: at(5), published_at: at(7) });
      await sql(`insert into blog_url_keys (id, entity_kind, entity_id, language_code, key) values (?, 'post', ?, 'en-US', ?)`, [randomUUID(), post, s('post-en')]);
      const polish = await blogPost('polish-post', {}, ['pl-PL']);
      await blogPost('inactive-post', { active: false });
      await blogPost('draft-post', { status: 'draft', published_at: null });
      await blogPost('deleted-post', { deleted_at: at(2) });
      await blogPost('other-post', {}, ['pl-PL'], [Y]);
      const left = await blogPost('left-post');
      await sql(`update blog_post_sales_channels set deleted_at = now() where blog_post_id = ?`, [left]);
      const everywhere = await blogCategory('category', { updated_at: at(3) });
      const english = await blogCategory('english-category', {}, ['en-US']);
      await blogCategory('disabled-category', { enabled: false });
      await blogCategory('other-category', {}, [], [Y]);

      const listed = await list('blog');
      expect(listed.map((e) => e.key)).toEqual([...[everywhere, english].sort().map((id) => `c:${id}`), 'index', ...[post, polish].sort().map((id) => `p:${id}`)]);
      const byKey = new Map(listed.map((e) => [e.key, e]));
      expect(paths(byKey.get(`p:${post}`))).toEqual([`/blog/${s('post')}`, `/en/blog/${s('post-en')}`]);
      expect(byKey.get(`p:${post}`)!.xDefaultPath).toBe(`/blog/${s('post')}`);
      expect(paths(byKey.get(`p:${polish}`))).toEqual([`/blog/${s('polish-post')}`]);
      expect(paths(byKey.get(`c:${everywhere}`))).toEqual([`/blog/${s('category')}`, `/en/blog/${s('category')}`]);
      expect(paths(byKey.get(`c:${english}`))).toEqual([`/en/blog/${s('english-category')}`]);
      expect(byKey.get(`c:${english}`)!.xDefaultPath).toBeNull();
      expect(paths(byKey.get('index'))).toEqual(['/blog', '/en/blog']);
      expect(listed.flatMap((e) => e.entries.map((entry) => entry.path)).filter((p) => p.includes('/tag/') || p.includes('?'))).toEqual([]);

      const times = (key: string) => Object.fromEntries(byKey.get(key)!.entries.map((e) => [e.languageCode, e.lastModified?.toISOString()]));
      expect(times(`p:${post}`)).toEqual({ 'pl-PL': at(7).toISOString(), 'en-US': at(7).toISOString() });
      expect(times(`c:${everywhere}`)).toEqual({ 'pl-PL': at(3).toISOString(), 'en-US': at(3).toISOString() });
      expect(times('index')).toEqual({ 'pl-PL': at(7).toISOString(), 'en-US': at(7).toISOString() });
    });

    it('lists nothing on a channel without blog routing', async () => {
      await blogPost('routed-off', {}, ['pl-PL'], [Y]);
      expect((await list('blog', Y, 100)).length).toBeGreaterThan(0);
      await h.settings.adminService.setValueForSubset('blog.enabled', [channelOf(Y).code], false, null, { kind: 'system', id: null } as never);
      expect(await list('blog', Y, 100)).toEqual([]);
    });
  });

  it('lists bare paths only, never a numbered page or a cursor (spec 221 FR-027)', async () => {
    for (const name of ['bare-1', 'bare-2', 'bare-3']) {
      await product(name);
      await category(name);
      await page(name);
      await blogPost(name);
    }
    for (const type of ['products', 'categories', 'cms', 'blog']) {
      // Two per page of the read, so every source has gone past its own first page.
      const paths = (await list(type)).flatMap((entity) => entity.entries.map((entry) => entry.path));
      expect(paths.length, type).toBeGreaterThan(2);
      expect(paths.filter((path) => /[?#]/.test(path)), type).toEqual([]);
    }
  });
});
