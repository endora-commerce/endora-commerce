import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  URL_REDIRECTS_MAP_COMPILED_EVENT,
  URL_REDIRECTS_RULES_CHANGED_EVENT,
  channelUrlLanguages,
  isRedirectSource,
  type CompiledRedirectMap,
} from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T059 — the backend sitemap and URL redirects (User Story 3, FR-038,
 * FR-039, SC-005; research R-11; ruling R2).
 *
 * A fixture channel in two prefixed languages with a live product, three live categories and a live
 * CMS page, and public "always" rules over some of their addresses — a language rule, a raw rule, a
 * pattern and a prefix — plus a lazy rule (its target is a product only one organisation may see)
 * over a live category address. The sitemap omits exactly the public rules' sources, per language,
 * and lists the lazy rule's source (ruling R2). The two `url_redirects` events mark every cached
 * sitemap stale; switching URL redirects off, or deleting the rules, lists every address again.
 *
 * **Parity with the storefront sitemap (SC-005).** The storefront filters its own sitemap through
 * the channel's public map with the same matcher (T060, T062). A backend process cannot render the
 * storefront's sitemap, so parity is asserted on the redirect filter itself: applying the public map
 * the storefront downloads to the unfiltered backend sitemap gives the filtered backend sitemap, URL
 * for URL. (What each sitemap enumerates in the first place — the storefront's static routes, blog
 * addresses and product cap — already differs, and is #2667's, not this feature's.)
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const RULES = '/api/v1/admin/url-redirects/rules';
const ORIGIN = 'http://test.local';
const ORG = '00000000-0000-4000-8000-0000000000ab';

describe('the backend sitemap omits redirected addresses (213 T059)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channel = { id: randomUUID(), code: `usm-${tag}` };
  const productId = randomUUID();
  const restrictedId = randomUUID();
  const categories = { tools: randomUUID(), garden: randomUUID(), hidden: randomUUID() };
  const pageId = randomUUID();
  const slug = {
    product: `drill-${tag}`,
    tools: `tools-${tag}`,
    garden: `garden-${tag}`,
    hidden: `hidden-${tag}`,
    page: `about-${tag}`,
  };
  const ruleIds: string[] = [];
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  const createRule = async (payload: Record<string, unknown>) => {
    const res = await h.app.inject({
      method: 'POST',
      url: RULES,
      cookies: ADMIN,
      payload: {
        salesChannelId: channel.id,
        languageCode: null,
        matchType: 'exact',
        target: { kind: 'path', path: `/landing-${tag}` },
        confirmShadowing: true,
        ...payload,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    ruleIds.push(id);
    return id;
  };

  /** The `<loc>` paths of the fixture channel's sitemap that belong to this file's fixture. */
  const sitemap = async (): Promise<string[]> => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/catalog/sitemap.xml', headers: { 'x-sales-channel': channel.code } });
    expect(res.statusCode, res.body).toBe(200);
    return [...res.body.matchAll(/<loc>([^<]+)<\/loc>/gu)]
      .map((m) => m[1]!.replace(ORIGIN, ''))
      .filter((path) => path.includes(tag))
      .sort();
  };

  /** The public map the storefront downloads for the fixture channel. */
  const storefrontMap = async (): Promise<CompiledRedirectMap> => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/storefront/url-redirects/map', headers: { 'x-sales-channel': channel.code } });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: CompiledRedirectMap }).data;
  };

  const EVERY_ADDRESS = [
    `/en/${slug.page}`,
    `/en/c/${slug.garden}`,
    `/en/c/${slug.hidden}`,
    `/en/c/${slug.tools}`,
    `/en/p/${slug.product}`,
    `/pl/${slug.page}`,
    `/pl/c/${slug.garden}`,
    `/pl/c/${slug.hidden}`,
    `/pl/c/${slug.tools}`,
    `/pl/p/${slug.product}`,
  ].sort();

  const REDIRECTED = [
    `/en/p/${slug.product}`, // language rule (en-US) on the product's logical address
    `/pl/c/${slug.tools}`, // raw rule on the category's Polish address
    `/pl/${slug.page}`, // language rule (pl-PL) on the CMS page's logical address
    `/en/c/${slug.garden}`, // pattern (en-US) `/c/garden-*`
    `/pl/c/${slug.garden}`, // raw prefix `/pl/c/garden-<tag>`
  ];

  beforeAll(async () => {
    h = await setupBackendServer();
    // Two languages, both prefixed (the column default for `prefix_default_language`).
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"213 sitemap"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channel.id, channel.code],
    );
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, visibility, allowed_organization_ids, created_at, updated_at)
       values (?, ?, ?, 'simple', 'active', 'Sitemap drill', null, 'public', '[]'::jsonb, now(), now()),
              (?, ?, ?, 'simple', 'active', 'Restricted drill', null, 'organization_restricted', ?::jsonb, now(), now())`,
      [productId, `USM-P-${tag}`.toUpperCase(), slug.product, restrictedId, `USM-R-${tag}`.toUpperCase(), `restricted-${tag}`, JSON.stringify([ORG])],
    );
    for (const id of [productId, restrictedId]) {
      await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel.id, id]);
    }
    for (const [key, id] of Object.entries(categories)) {
      await sql(`insert into categories (id, name, slug, created_at, updated_at) values (?, ?::jsonb, ?, now(), now())`, [
        id,
        JSON.stringify({ 'en-US': `213 ${key}` }),
        slug[key as keyof typeof categories],
      ]);
      await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [channel.id, id]);
    }
    await sql(
      `insert into cms_pages (id, path, status, name, slug, active, content, languages, version, created_at, updated_at)
       values (?, ?, 'published', '213 about', ?, true, '{}'::jsonb, '["en-US","pl-PL"]'::jsonb, 1, now(), now())`,
      [pageId, slug.page, slug.page],
    );
    await sql(`insert into sales_channel_cms_pages (sales_channel_id, cms_page_id) values (?, ?)`, [channel.id, pageId]);

    await createRule({ languageCode: 'en-US', source: `/p/${slug.product}` });
    await createRule({ source: `/pl/c/${slug.tools}` });
    await createRule({ languageCode: 'pl-PL', source: `/${slug.page}` });
    await createRule({ languageCode: 'en-US', matchType: 'pattern', source: '/c/garden-*' });
    await createRule({ matchType: 'prefix', source: `/pl/c/${slug.garden}` });
    // Lazy: an "always" rule to a product only one organisation may see, over a live category page.
    await createRule({ source: `/en/c/${slug.hidden}`, target: { kind: 'entity', entityType: 'product', entityId: restrictedId } });
  });

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from url_redirect_rules where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from sitemap_cache where key = ?`, [channel.code]);
    await sql(`delete from sales_channel_cms_pages where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from cms_pages where id = ?`, [pageId]);
    await sql(`delete from sales_channel_categories where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from categories where id in (?, ?, ?)`, Object.values(categories));
    await sql(`delete from sales_channel_products where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from products where id in (?, ?)`, [productId, restrictedId]);
    await sql(`delete from sales_channels where id = ?`, [channel.id]);
    await teardownBackendServer(h);
  });

  // `backend/.env` may set it; the harness's own base URL is what these cases read.
  beforeEach(() => {
    vi.stubEnv('STOREFRONT_BASE_URL', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('omits the sources of public rules per language, and lists a live page that is a lazy rule\'s source (US3 scenarios 1, 4; ruling R2)', async () => {
    await vi.waitFor(async () => {
      expect(await sitemap()).toEqual(EVERY_ADDRESS.filter((path) => !REDIRECTED.includes(path)));
    });
    const listed = await sitemap();
    expect(listed).toContain(`/en/c/${slug.hidden}`);
    expect(listed).toContain(`/pl/p/${slug.product}`);
  });

  it('lists every address with URL redirects switched off (US3 scenario 3)', async () => {
    const off = await withModuleOff('url_redirects', 'deactivated', () => sitemap());
    expect(off).toEqual(EVERY_ADDRESS);
  });

  it('omits exactly what the public map the storefront downloads redirects (SC-005)', async () => {
    const every = await withModuleOff('url_redirects', 'deactivated', () => sitemap());
    const map = await storefrontMap();
    const languages = channelUrlLanguages({
      defaultLanguage: 'en-US',
      languages: ['en-US', 'pl-PL'],
      prefixDefaultLanguage: true,
    });
    // The request the storefront middleware parses from each address: the prefix names the language.
    const requestOf = (path: string) => {
      const [, first = '', ...rest] = path.split('/');
      const language = languages.find((l) => l.prefix === first);
      return {
        rawPath: path,
        search: '',
        language: language === undefined ? null : { code: language.languageCode, logicalPath: `/${rest.join('/')}`, prefix: `/${first}` },
      };
    };
    const filteredByStorefrontMap = every.filter((path) => !isRedirectSource(map, requestOf(path)));
    expect(await sitemap()).toEqual(filteredByStorefrontMap);
    // The lazy rule never reaches the public map, so it cannot hide anything in either sitemap.
    expect(JSON.stringify(map)).not.toContain(slug.hidden);
  });

  it.each([
    [URL_REDIRECTS_RULES_CHANGED_EVENT, () => ({ salesChannelIds: [channel.id] })],
    [URL_REDIRECTS_MAP_COMPILED_EVENT, () => ({ salesChannelId: channel.id })],
  ])('%s marks every cached sitemap stale (FR-039)', async (event, payload) => {
    // Two fresh cached documents: the fixture channel's and the seeded retail channel's. Serving one
    // may compile a channel's map first, whose own event marks them stale again — so until both stay fresh.
    await vi.waitFor(async () => {
      await sitemap();
      const retail = await h.app.inject({ method: 'GET', url: '/api/v1/catalog/sitemap.xml', headers: { 'x-sales-channel': 'pl_retail' } });
      expect(retail.statusCode).toBe(200);
      const fresh = (await sql(`select count(*)::int as n from sitemap_cache where key in (?, 'pl_retail') and generated_at > to_timestamp(0)`, [
        channel.code,
      ])) as Array<{ n: number }>;
      expect(fresh[0]!.n).toBe(2);
    });

    h.eventBus.emit(event as never, { eventId: randomUUID(), occurredAt: new Date().toISOString(), ...payload() } as never);

    await vi.waitFor(async () => {
      const rows = (await sql(`select key, generated_at from sitemap_cache`)) as Array<{ key: string; generated_at: Date }>;
      expect(rows.filter((row) => new Date(row.generated_at).getTime() !== 0)).toEqual([]);
    });
  });

  it('lists the addresses again once the rules are deleted (US3 scenario 2)', async () => {
    for (const id of ruleIds) {
      const res = await h.app.inject({ method: 'DELETE', url: `${RULES}/${id}`, cookies: ADMIN });
      expect(res.statusCode, res.body).toBe(204);
    }
    await vi.waitFor(async () => {
      expect(await sitemap()).toEqual(EVERY_ADDRESS);
    });
  });
});
