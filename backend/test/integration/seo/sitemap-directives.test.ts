import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SitemapChange } from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { SITEMAP_ORIGIN, readSitemap, sitemapPaths } from '../../helpers/sitemap.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/220-page-robots-canonical/` T062, T063 — `contracts/sitemap-indexability.md` over a booted
 * backend and the built-in products source: a language version a page's directives exclude (its own
 * robots `noindex`, or an active canonical override) is not listed, is no alternate of its siblings
 * and is never their `x-default` (SC-003, FR-020); a directive write marks the pages it names at the
 * sources of their type (FR-021); with `seo` off there is no sitemap, and on again the directives
 * apply (FR-050).
 *
 * Two channels in two languages, with the directives stored in one language of one channel each.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };

describe('the sitemap leaves out the language versions a page excludes (220 PR-5)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  /** Default Polish, English under `/en`. */
  const retail = { id: randomUUID(), code: `sdr-${tag}`, defaultLanguage: 'pl-PL', languages: ['pl-PL', 'en-US'] };
  /** Default English, Polish under `/pl`. */
  const wholesale = { id: randomUUID(), code: `sdw-${tag}`, defaultLanguage: 'en-US', languages: ['en-US', 'pl-PL'] };
  const products = Array.from({ length: 7 }, () => randomUUID());
  const slug = (n: number) => `sd-${n}-${tag}`;
  const categoryId = randomUUID();
  const notified: Array<[string, SitemapChange]> = [];
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  const directive = (
    n: number,
    over: { channelId?: string; locale?: string; robots?: string; canonical?: { entityType: string; entityId: string } | { path: string } },
  ) =>
    sql(
      `insert into seo_meta_overrides
         (id, entity_type, entity_id, sales_channel_id, locale, robots, canonical_kind, canonical_entity_type, canonical_entity_id, canonical_path, created_at, updated_at)
       values (?, 'product', ?, ?, ?, ?, ?, ?, ?, ?, now(), now())`,
      [
        randomUUID(),
        products[n],
        over.channelId ?? null,
        over.locale ?? null,
        over.robots ?? null,
        over.canonical === undefined ? null : 'path' in over.canonical ? 'path' : 'entity',
        over.canonical !== undefined && 'entityType' in over.canonical ? over.canonical.entityType : null,
        over.canonical !== undefined && 'entityId' in over.canonical ? over.canonical.entityId : null,
        over.canonical !== undefined && 'path' in over.canonical ? over.canonical.path : null,
      ],
    );

  /** What each channel lists of this file's products (its category is listed too, and left aside). */
  const listed = async (channelCode: string) => {
    const xml = await readSitemap(h.app, channelCode, { rebuild: true });
    return { xml, paths: sitemapPaths(xml).filter((path) => path.includes(`/p/sd-`) && path.includes(tag)).sort() };
  };
  /** Neither listed nor named by any alternate, `x-default` included. */
  const absent = (xml: string, path: string) => {
    expect(xml, path).not.toContain(`<loc>${SITEMAP_ORIGIN}${path}</loc>`);
    expect(xml, path).not.toContain(`href="${SITEMAP_ORIGIN}${path}"`);
  };
  const xDefaultOf = (xml: string, n: number): string | null => {
    const block = xml.split('<url>').find((url) => url.includes(slug(n)));
    return block?.match(/hreflang="x-default" href="([^"]+)"/)?.[1]?.replace(SITEMAP_ORIGIN, '') ?? null;
  };

  /** SC-003 on both channels: exactly the versions no directive excludes, and no pointer to the others. */
  async function expectDirectivesApplied(): Promise<void> {
    const r = await listed(retail.code);
    expect(r.paths).toEqual(
      [
        `/p/${slug(0)}`, // en-US excluded by its own NOINDEX
        `/en/p/${slug(1)}`, // pl-PL (the default) excluded by an active override to product 2
        `/p/${slug(2)}`, `/en/p/${slug(2)}`,
        `/p/${slug(3)}`, `/en/p/${slug(3)}`,
        `/p/${slug(4)}`, `/en/p/${slug(4)}`,
        `/p/${slug(5)}`, `/en/p/${slug(5)}`,
      ].sort(),
    );
    absent(r.xml, `/en/p/${slug(0)}`);
    absent(r.xml, `/p/${slug(1)}`);
    // A page left with one version has no alternates at all (217); one with both keeps its x-default.
    expect(xDefaultOf(r.xml, 1)).toBeNull();
    expect(xDefaultOf(r.xml, 2)).toBe(`/p/${slug(2)}`);

    const w = await listed(wholesale.code);
    expect(w.paths).toEqual(
      [
        `/p/${slug(0)}`, `/pl/p/${slug(0)}`,
        `/p/${slug(1)}`, `/pl/p/${slug(1)}`,
        `/p/${slug(2)}`, `/pl/p/${slug(2)}`,
        `/p/${slug(3)}`, // pl-PL excluded by its own NOINDEX
        `/pl/p/${slug(4)}`, // en-US (the default) excluded by a path override product 2 holds
        `/p/${slug(5)}`, `/pl/p/${slug(5)}`,
      ].sort(),
    );
    absent(w.xml, `/pl/p/${slug(3)}`);
    absent(w.xml, `/p/${slug(4)}`);
    expect(xDefaultOf(w.xml, 4)).toBeNull();
    expect(xDefaultOf(w.xml, 2)).toBe(`/p/${slug(2)}`);
  }

  beforeAll(async () => {
    h = await setupBackendServer({ registrations: { seoSitemapNotify: (type: string, change: SitemapChange) => void notified.push([type, change]) } });
    for (const channel of [retail, wholesale]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, prefix_default_language, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"220 sitemap"}'::jsonb, ?, ?::jsonb, false, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [channel.id, channel.code, channel.defaultLanguage, JSON.stringify(channel.languages)],
      );
    }
    for (const [n, id] of products.entries()) {
      await sql(
        `insert into products (id, sku, slug, type, status, name, visibility, allowed_organization_ids, created_at, updated_at)
         values (?, ?, ?, 'simple', 'active', ?, 'public', '[]', now(), now())`,
        [id, slug(n).toUpperCase(), slug(n), slug(n)],
      );
      // The last product is on no channel: it only names the category below.
      if (n < 6) for (const channel of [retail, wholesale]) await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel.id, id]);
    }
    await sql(
      `insert into categories (id, name, slug, is_active, parent_category_id, created_at, updated_at)
       values (?, '{"en-US":"Drills"}'::jsonb, ?, true, null, now(), now())`,
      [categoryId, `sd-drills-${tag}`],
    );
    await h.salesChannels.cache.invalidateAll();
  }, 180_000);

  afterAll(async () => {
    if (!h) return;
    const list = (ids: readonly string[]) => ids.map(() => '?').join(', ');
    await sql(`delete from seo_meta_overrides where entity_id in (${list([...products, categoryId])})`, [...products, categoryId]);
    await sql(`delete from sales_channel_products where product_id in (${list(products)})`, products);
    await sql(`delete from products where id in (${list(products)})`, products);
    await sql(`delete from categories where id = ?`, [categoryId]);
    await sql(`delete from sales_channels where id in (?, ?)`, [retail.id, wholesale.id]);
    await h.salesChannels.cache.invalidateAll();
    await teardownBackendServer(h);
  });

  it('lists every version while no directive is stored', async () => {
    expect((await listed(retail.code)).paths).toHaveLength(12);
    expect((await listed(wholesale.code)).paths).toHaveLength(12);
  });

  it('leaves out each excluded version, names none as an alternate or x-default, and keeps its siblings (SC-003)', async () => {
    await directive(0, { channelId: retail.id, locale: 'en-US', robots: 'NOINDEX, FOLLOW' });
    await directive(1, { channelId: retail.id, locale: 'pl-PL', canonical: { entityType: 'product', entityId: products[2]! } });
    await directive(3, { channelId: wholesale.id, locale: 'pl-PL', robots: 'NOINDEX, NOFOLLOW' });
    await directive(4, { channelId: wholesale.id, locale: 'en-US', canonical: { path: `/p/${slug(2)}` } });
    // A stored value that excludes nothing changes nothing.
    await directive(5, { robots: 'INDEX, FOLLOW' });
    await expectDirectivesApplied();
  }, 60_000);

  it('serves no sitemap while seo is off, and applies the directives again once it is back (FR-050)', async () => {
    await withModuleOff('seo', 'deactivated', async () => {
      for (const url of ['/api/v1/catalog/sitemap.xml', '/api/v1/storefront/seo/sitemap']) {
        const res = await h.app.inject({ method: 'GET', url, headers: { 'x-sales-channel': retail.code } });
        expect(res.statusCode, url).toBe(503);
        expect(res.json().error.code, url).toBe('MODULE_DISABLED');
      }
    });
    await expectDirectivesApplied();
  }, 60_000);

  it('marks a written page and every page naming it at the sources of their types (T062, FR-021)', async () => {
    await directive(6, { canonical: { entityType: 'category', entityId: categoryId } });
    notified.length = 0;
    const saved = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/seo/meta/category/${categoryId}`,
      cookies: ADMIN,
      payload: { locale: 'en-US', robots: 'NOINDEX, FOLLOW' },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    await expect.poll(() => notified.length).toBeGreaterThanOrEqual(2);
    expect(notified).toEqual(
      expect.arrayContaining([
        ['categories', { salesChannelIds: null, entityIds: [categoryId] }],
        ['products', { salesChannelIds: null, entityIds: [products[6]] }],
      ]),
    );
    // Only the types whose source lists such pages: no CMS mark for a category and a product.
    expect(notified.map(([type]) => type).filter((type) => type !== 'categories' && type !== 'products')).toEqual([]);
  });
});
