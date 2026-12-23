import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { UrlAddressSource } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/218-filter-landing-pages/` — which categories a channel shows, as filter landing pages see
 * it (issue #2680's rule): on a channel with live category assignments, a category is shown only
 * when it and every ancestor are assigned there; a channel with none shows every category. A landing
 * page lives under a category, so it has an address — in the storefront index and in the
 * `filter_landing_page` address source — only on a channel that shows its category.
 *
 * The module does not state the rule: it asks `catalogCategoryReadPort.reachableStorefrontPaths`
 * (without `memberOnly`) and takes the categories it answers. Until that read applies #2680's
 * `categoriesShownInChannel` — on the day spec 218 takes `master` with #2680 in it — the restricted
 * channel's case is skipped: remove `.skip` from it in the same change that makes the read apply
 * the rule. The open channel's case holds today and must hold after.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const CATEGORIES = '/api/v1/admin/catalog/categories';
const LANDING = '/api/v1/admin/filter-landing-pages';
const STOREFRONT = '/api/v1/storefront/filter-landing-pages';

describe('filter landing pages follow the categories a channel shows (#2680)', () => {
  let h: BackendServerHandle;
  const queue = { add: async () => ({}), close: async () => undefined, upsertJobScheduler: async () => undefined };
  const tag = randomUUID().replace(/-/g, '').slice(0, 8);
  const open = { id: randomUUID(), code: `t218o-${tag}` };
  const restricted = { id: randomUUID(), code: `t218s-${tag}` };
  const brand = `flpc_brand_${tag}`;
  const categories: Record<string, string> = {};
  const pages: Record<string, string> = {};

  const sql = <T = unknown>(text: string, params: unknown[] = []) => h.em().fork().getConnection().execute(text, params) as Promise<T>;
  const source = (): UrlAddressSource => {
    const registry = h.container.resolve<{ registered(): ReadonlyArray<{ source: UrlAddressSource }> }>('urlAddressSourceRegistry');
    return registry.registered().find((entry) => entry.source.entityType === 'filter_landing_page')!.source;
  };

  async function category(name: string, parentCategoryId?: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: CATEGORIES,
      cookies: ADMIN,
      payload: { name: { 'pl-PL': name }, slug: `${name}-${tag}`, ...(parentCategoryId === undefined ? {} : { parentCategoryId }) },
    });
    expect(res.statusCode, res.body).toBe(201);
    categories[name] = (res.json() as { data: { id: string } }).data.id;
    return categories[name]!;
  }

  async function landing(name: string, channelId: string, categoryId: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: LANDING,
      cookies: ADMIN,
      payload: {
        salesChannelId: channelId,
        categoryId,
        code: `${name}-${tag}`,
        filters: [{ attributeKey: brand, values: ['bosch'] }],
        languages: [{ languageCode: 'pl-PL', slug: `${name}-${tag}`, title: name, heading: name }],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    pages[name] = (res.json() as { data: { id: string } }).data.id;
    return pages[name]!;
  }

  /** The landing page ids the storefront index lists for the category on the channel. */
  async function listed(channelCode: string, categoryId: string): Promise<string[]> {
    const res = await h.app.inject({ method: 'GET', url: `${STOREFRONT}/categories/${categoryId}?language=pl-PL`, headers: { 'x-sales-channel': channelCode } });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { landingPages: Array<{ id: string }> } }).data.landingPages.map((entry) => entry.id);
  }

  /** The page ids among `ids` the address source lists on the channel. */
  async function tracked(channelId: string, ids: readonly string[]): Promise<string[]> {
    const { items } = await source().listAddresses!(channelId, null, 1_000);
    return [...new Set(items.map((item) => item.entityId))].filter((id) => ids.includes(id)).sort();
  }

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectReconcileQueue: queue, urlRedirectReconcileKeyPrefix: `url_redirects:test-${tag}:` } });
    for (const channel of [open, restricted]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, prefix_default_language, active, created_at, updated_at)
         values (?, ?, '{"en-US":"T218 channel categories"}'::jsonb, 'pl-PL', '["pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', false, true, now(), now())`,
        [channel.id, channel.code],
      );
    }
    const attribute = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/attributes',
      cookies: ADMIN,
      payload: {
        key: brand,
        label: { 'en-US': brand },
        labelDefault: brand,
        type: 'select',
        isSearchable: false,
        isFilterable: true,
        isVariantAxis: false,
        options: [{ value: 'bosch', labelDefault: 'Bosch', isDefault: false }],
      },
    });
    expect(attribute.statusCode, attribute.body).toBe(201);

    // tools ─ drills; garden. The restricted channel assigns drills and garden, not tools.
    await category('tools');
    await category('drills', categories['tools']);
    await category('garden');
    for (const id of [categories['drills'], categories['garden']]) {
      await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [restricted.id, id]);
    }
    await landing('open-drills', open.id, categories['drills']!);
    await landing('restricted-drills', restricted.id, categories['drills']!);
    await landing('restricted-garden', restricted.id, categories['garden']!);
  });

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from filter_landing_pages where sales_channel_id in (?, ?)`, [open.id, restricted.id]);
    await sql(`delete from sales_channel_categories where sales_channel_id in (?, ?)`, [open.id, restricted.id]);
    for (const name of ['drills', 'tools', 'garden']) if (categories[name] !== undefined) await sql(`delete from categories where id = ?`, [categories[name]]);
    await sql(`delete from sales_channels where id in (?, ?)`, [open.id, restricted.id]);
    await teardownBackendServer(h);
  });

  it('a channel without category assignments shows every category: its landing page has an address and is listed', async () => {
    const id = pages['open-drills']!;
    expect(await listed(open.code, categories['drills']!)).toEqual([id]);
    expect([...(await source().compileAddresses(open.id, [id])).keys()]).toEqual([id]);
    expect(await tracked(open.id, [id])).toEqual([id]);
  });

  it('a landing page under a category assigned with every ancestor is listed on a restricted channel', async () => {
    const id = pages['restricted-garden']!;
    expect(await listed(restricted.code, categories['garden']!)).toEqual([id]);
    expect(await tracked(restricted.id, [id])).toEqual([id]);
  });

  // Turns on when `reachableStorefrontPaths` applies #2680's `categoriesShownInChannel` (218 meets #2680 on master).
  it.skip('a landing page under a category the channel does not show (its parent unassigned) has no address and is not listed', async () => {
    const id = pages['restricted-drills']!;
    expect(await listed(restricted.code, categories['drills']!)).toEqual([]);
    expect((await source().compileAddresses(restricted.id, [id])).size).toBe(0);
    expect(await tracked(restricted.id, [id])).toEqual([]);
    const visitor = { salesChannelId: restricted.id, customerAccountId: null, organizationId: null };
    expect(await source().visibleAddress(visitor, id, 'pl-PL')).toBeNull();
  });
});
