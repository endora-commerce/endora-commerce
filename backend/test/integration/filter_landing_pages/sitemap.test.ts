import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import type { FilterLandingPagesCradle } from '@endora-commerce/mod-filter-landing-pages/backend';
import { withModuleOff } from '../../helpers/off-state.js';
import { readSitemap, sitemapPaths, withSitemapOrigin } from '../../helpers/sitemap.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/218-filter-landing-pages/` T063 (FR-020 – FR-023, FR-050; research R-8) — the `landing` type
 * of a channel's sitemap on the composed server: the real catalogue, membership, redirects and `seo`.
 *
 * Which categories a channel shows is issue #2680's rule, and a landing page follows its category:
 * with no category assigned, every one; with any, those assigned together with every ancestor. Every
 * expectation about the sitemap is paired with what the address itself answers.
 *
 * What `seo` does for every contributor alike — carrying an off module's files into a new generation,
 * dropping an absent one's, rendering one part again — is `seo/sitemap-contributor-off.test.ts`'s and
 * `seo/sitemap-freshness.test.ts`'s. The harness has no queue: each read refreshes the sitemap in place.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const LANDING = '/api/v1/admin/filter-landing-pages';
const STOREFRONT = '/api/v1/storefront/filter-landing-pages';

describe('filter landing pages in the sitemap (218 T063)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channel = { id: randomUUID(), code: `t218m-${tag}` };
  const headers = { 'x-sales-channel': channel.code };
  const brand = `flpm_brand_${tag}`;
  const uses = `flpm_uses_${tag}`;
  const categories: Record<string, string> = {};
  const pages: Record<string, string> = {};

  const sql = async <T = unknown>(query: string, params: unknown[] = []): Promise<T> => (await h.em().fork().getConnection().execute(query, params)) as T;
  const cradle = () => h.container.cradle as unknown as FilterLandingPagesCradle & {
    salesChannelMembershipPort: {
      addToChannel(channelId: string, type: string, id: string): Promise<unknown>;
      removeFromChannel(channelId: string, type: string, id: string): Promise<unknown>;
    };
  };

  async function post(url: string, payload: Record<string, unknown>): Promise<string> {
    const res = await h.app.inject({ method: 'POST', url, cookies: ADMIN, payload });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }
  const category = async (name: string, parent?: string) => {
    categories[name] = await post('/api/v1/admin/catalog/categories', {
      name: { 'pl-PL': name, 'en-US': name },
      slug: `flpm-${name}-${tag}`,
      ...(parent === undefined ? {} : { parentCategoryId: categories[parent] }),
    });
  };
  const version = (languageCode: string, slug: string) => ({ languageCode, slug, title: slug, heading: slug });
  const landing = async (name: string, categoryName: string, filter: [string, string], languages = [version('pl-PL', name), version('en-US', name)]) => {
    pages[name] = await post(LANDING, { salesChannelId: channel.id, categoryId: categories[categoryName], code: `${name}-${tag}`, filters: [{ attributeKey: filter[0], values: [filter[1]] }], languages });
  };
  const key = (categoryName: string) => `flpm-${categoryName}-${tag}`;
  /** The landing addresses the sitemap lists: a category's address with one segment more. */
  const listed = async () => sitemapPaths(await readSitemap(h.app, channel.code)).filter((path) => /\/c\/[^/]+\/[^/]+$/.test(path)).sort();
  const both = (categoryName: string, slug: string) => [`/c/${key(categoryName)}/${slug}`, `/en/c/${key(categoryName)}/${slug}`];
  const status = async (categoryName: string, slug: string) =>
    (await h.app.inject({ method: 'GET', url: `${STOREFRONT}/resolve?categoryId=${categories[categoryName]}&slug=${slug}&language=pl-PL`, headers })).statusCode;
  const files = async () =>
    withSitemapOrigin(async () => {
      const res = await h.app.inject({ method: 'GET', url: '/api/v1/storefront/seo/sitemap', headers });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: { files: Array<{ name: string }> } }).data.files.map((file) => file.name);
    });
  /** The subscribers run after the write that caused them. */
  const settled = (question: () => Promise<void>) => vi.waitFor(question, { timeout: 10_000, interval: 100 });

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "prefix_default_language", "active", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T218M"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', false, true, now(), now())`,
      [channel.id, channel.code],
    );
    for (const [attribute, type, options] of [[brand, 'select', ['bosch']], [uses, 'select', ['metal', 'wood']]] as const) {
      await post('/api/v1/admin/catalog/attributes', {
        key: attribute, label: { 'en-US': attribute }, labelDefault: attribute, type, isSearchable: false, isFilterable: true, isVariantAxis: false,
        options: options.map((value) => ({ value, labelDefault: value, isDefault: false })),
      });
    }
    // root ─ child;  other
    await category('root');
    await category('child', 'root');
    await category('other');
    for (const name of ['root', 'child', 'other']) {
      const sku = `FLPM-${name}-${tag}`.toUpperCase();
      const product = await post('/api/v1/admin/catalog/products', { sku, type: 'simple', name: sku, description: sku, categoryIds: [categories[name]], attributeValues: {}, visibility: 'public' });
      await sql(`update "products" set "status" = 'active', "attribute_values" = "attribute_values" || ?::jsonb where "id" = ?`, [JSON.stringify({ [brand]: 'bosch', [uses]: 'wood' }), product]);
      await cradle().salesChannelMembershipPort.addToChannel(channel.id, 'product', product);
      await landing(`${name}-bosch`, name, [brand, 'bosch']);
    }
    // No product is used on metal.
    await landing('empty', 'other', [uses, 'metal']);
  }, 180_000);

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from "filter_landing_pages" where "sales_channel_id" = ?`, [channel.id]);
    await teardownBackendServer(h);
  });

  it('on a channel with no category assigned, lists the landing pages of every category, and none without a product', async () => {
    expect(await listed()).toEqual([...both('root', 'root-bosch'), ...both('child', 'child-bosch'), ...both('other', 'other-bosch')].sort());
    expect(await status('other', 'empty')).toBe(200);
    const names = await files();
    expect(names).toContain('sitemap-landing-1.xml');
    expect(names).toEqual([...names].sort());
    expect(await sql(`select distinct "contributor_module_id" from "sitemap_file" where "sales_channel_id" = ? and "type" = 'landing'`, [channel.id])).toEqual([{ contributor_module_id: 'filter_landing_pages' }]);
  });

  it('lists bare addresses only: no page, no cursor, no fragment (specs/221-numbered-pagination FR-027)', async () => {
    const paths = sitemapPaths(await readSitemap(h.app, channel.code));
    for (const kind of [/^\/p\/[^/]+$/, /^\/c\/[^/]+$/, /^\/c\/[^/]+\/[^/]+$/]) expect(paths.some((path) => kind.test(path)), String(kind)).toBe(true);
    expect(paths.filter((path) => /[?#]/.test(path))).toEqual([]);
  });

  it('on a channel with assignments, lists those whose category and every ancestor are assigned; the others answer 404', async () => {
    const { salesChannelMembershipPort: membership, filterLandingPagesSitemapSource: source } = cradle();
    expect(await status('root', 'root-bosch')).toBe(200);
    const notify = vi.spyOn(source, 'notify');
    try {
      // The child alone: its parent is not assigned, so the channel shows neither of them.
      await membership.addToChannel(channel.id, 'category', categories['child']!);
      await settled(async () => {
        expect(notify).toHaveBeenCalledWith({ salesChannelIds: [channel.id], entityIds: null });
        expect(await status('other', 'other-bosch')).toBe(404);
      });
      expect([await status('root', 'root-bosch'), await status('child', 'child-bosch')]).toEqual([404, 404]);
      expect(await listed()).toEqual([]);

      await membership.addToChannel(channel.id, 'category', categories['root']!);
      await settled(async () => expect(await status('child', 'child-bosch')).toBe(200));
      expect([await status('root', 'root-bosch'), await status('other', 'other-bosch')]).toEqual([200, 404]);
      expect(await listed()).toEqual([...both('root', 'root-bosch'), ...both('child', 'child-bosch')].sort());
    } finally {
      notify.mockRestore();
    }
    // The last one removed: every category again.
    await membership.removeFromChannel(channel.id, 'category', categories['child']!);
    await membership.removeFromChannel(channel.id, 'category', categories['root']!);
    await settled(async () => expect(await status('other', 'other-bosch')).toBe(200));
    expect((await listed()).length).toBe(6);
  });

  it('a Command that assigns many categories drops, reports and calls the storefront once', async () => {
    const names = Array.from({ length: 12 }, (_, n) => `many${n}`);
    for (const name of names) await category(name);
    const ids = names.map((name) => categories[name]!);
    const { filterLandingPagesRevalidator, filterLandingPageIndex, filterLandingPagesSitemapSource } = cradle();
    const membership = h.container.resolve<SalesChannelMembershipPort>('salesChannelMembershipPort');
    const revalidate = vi.spyOn(filterLandingPagesRevalidator, 'revalidate').mockResolvedValue(undefined);
    const publishDrop = vi.spyOn(filterLandingPageIndex, 'publishDrop');
    const notify = vi.spyOn(filterLandingPagesSitemapSource, 'notify');
    const run = (method: 'addManyToChannel' | 'removeManyFromChannel') =>
      withSystemScopeActingFor(TEST_ADMIN_ID, 'test: 218 bulk assignment', () =>
        h.container.resolve<CommandBus>('commandBus').run({
          action: 'test.assign_categories',
          objectType: 'sales_channel',
          objectId: channel.id,
          run: async ({ em }) => ({ result: await membership[method](channel.id, 'category', ids, { em }), after: {} }),
        }),
      );
    try {
      for (const method of ['addManyToChannel', 'removeManyFromChannel'] as const) {
        for (const spy of [revalidate, publishDrop, notify]) spy.mockClear();
        expect((await run(method)).changedIds).toHaveLength(12);
        // Within the Command's own dispatch: the writer answers with all of it done.
        expect(revalidate.mock.calls).toEqual([[['filter-landing-pages']]]);
        expect(publishDrop.mock.calls).toEqual([[[channel.id], []]]);
        expect(notify.mock.calls).toEqual([[{ salesChannelIds: [channel.id], entityIds: null }]]);
        expect(await status('other', 'other-bosch')).toBe(method === 'addManyToChannel' ? 404 : 200);
      }
    } finally {
      for (const spy of [revalidate, publishDrop, notify]) spy.mockRestore();
    }
  });

  it('says in the panel that a page is hidden because its category is not assigned, and not where a parent is switched off', async () => {
    const reasons = async () => ((await h.app.inject({ method: 'GET', url: `${LANDING}/${pages['child-bosch']}`, cookies: ADMIN })).json() as { data: { state: string; stateReasons: string[] } }).data;
    const { salesChannelMembershipPort: membership } = cradle();
    const setRoot = async (isActive: boolean) => {
      const res = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/catalog/categories/${categories['root']}`, cookies: ADMIN, payload: { isActive } });
      expect(res.statusCode, res.body).toBe(200);
    };
    await membership.addToChannel(channel.id, 'category', categories['child']!);
    // Assigned itself, under a parent that is not.
    expect(await reasons()).toMatchObject({ state: 'category_unavailable', stateReasons: ['not_assigned'] });
    await setRoot(false);
    expect(await reasons()).toMatchObject({ state: 'category_unavailable', stateReasons: ['unreachable'] });
    await setRoot(true);
    await membership.removeFromChannel(channel.id, 'category', categories['child']!);
    expect(await reasons()).toMatchObject({ state: 'ok', stateReasons: [] });
  });

  it('lists every category again once the only assigned one is deleted', async () => {
    await category('doomed');
    await cradle().salesChannelMembershipPort.addToChannel(channel.id, 'category', categories['doomed']!);
    await settled(async () => expect(await status('other', 'other-bosch')).toBe(404));
    const res = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/catalog/categories/${categories['doomed']}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBeLessThan(300);
    await settled(async () => expect(await status('other', 'other-bosch')).toBe(200));
    expect((await listed()).length).toBe(6);
  });

  it('follows a changed URL key of the category and a page switched off', async () => {
    const renamed = `flpm-renamed-${tag}`;
    const patch = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/catalog/categories/${categories['other']}`, cookies: ADMIN, payload: { slug: renamed } });
    expect(patch.statusCode, patch.body).toBe(200);
    expect(await listed()).toContain(`/c/${renamed}/other-bosch`);
    expect(await listed()).not.toContain(`/c/${key('other')}/other-bosch`);

    const page = ((await h.app.inject({ method: 'GET', url: `${LANDING}/${pages['other-bosch']}`, cookies: ADMIN })).json() as { data: { version: number; code: string; filters: unknown; position: number } }).data;
    const put = await h.app.inject({
      method: 'PUT', url: `${LANDING}/${pages['other-bosch']}`, cookies: ADMIN,
      payload: { expectedVersion: page.version, code: page.code, filters: page.filters, position: page.position, isActive: false, languages: [version('pl-PL', 'other-bosch')] },
    });
    expect(put.statusCode, put.body).toBe(200);
    expect((await listed()).some((path) => path.endsWith('/other-bosch'))).toBe(false);
  });

  it('with the module off, no landing file is served and every other one stays; on again, it is back', async () => {
    const before = await files();
    await withModuleOff('filter_landing_pages', 'deactivated', async () => {
      expect(await files()).toEqual(before.filter((name) => !name.startsWith('sitemap-landing-')));
    });
    expect(await files()).toEqual(before);
  });
});
