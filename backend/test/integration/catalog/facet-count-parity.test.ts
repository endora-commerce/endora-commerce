import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  createMinimumProduct,
  minimumFixtureRun,
  type MinimumProductFixture,
} from '../../helpers/order-minimum-fixture.js';
import {
  clearProductScopes,
  clearValueOverrides,
  setChannelStatus,
  setLanguageStatus,
  setNameOverride,
} from '../../helpers/product-scope-fixture.js';
import { seedScopedValues } from '../../helpers/scoped-values.js';

/**
 * Issue #2853 — the filter counts of a text search are the counts of the listing that search
 * shows, with values overridden per channel and per channel × language.
 *
 * Since #2848 the counts' statement joins the scope tables as `c` and `cl`, while the effective
 * Name and attribute expressions inside it (`effective-value.sql.ts`) name two **columns** of a
 * derived table `c` and `cl`. Every product but one therefore carries both scope rows, so a name
 * resolved to the outer tables would change an answer rather than read as NULL.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };

describe('filter counts of a text search over effective values [integration]', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  const attributeKey = `i2853_finish_${RUN}`;
  const products: Record<string, MinimumProductFixture> = {};
  const ids = () => Object.values(products).map((p) => p.id);
  const labelOf = (id: string) => Object.entries(products).find(([, p]) => p.id === id)?.[0];

  let languagesBefore: unknown;
  const setLanguages = (id: string, languages: unknown) =>
    h.em().execute(`update sales_channels set languages = ?::jsonb where id = ?`, [JSON.stringify(languages), id]);

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const channelId = (await em.findOneOrFail(SalesChannel, { code: 'pl_retail' })).id;
    // The test seed gives the channel no languages, which makes every page a default-language one.
    [{ languages: languagesBefore }] = await em.execute<[{ languages: unknown }]>(
      `select languages from sales_channels where id = ?`,
      [channelId],
    );
    await setLanguages(channelId, ['pl-PL', 'en-US']);
    const attr = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/attributes',
      payload: {
        key: attributeKey,
        label: { 'en-US': 'Finish', 'pl-PL': 'Wykończenie' },
        type: 'input',
        isSearchable: true,
        isFilterable: true,
        isVariantAxis: false,
        isVisibleOnProductPage: true,
        scopable: true,
      },
      cookies: ADMIN,
    });
    expect(attr.statusCode, attr.body).toBe(201);

    for (const label of ['base', 'channel', 'language', 'both', 'bare', 'off']) {
      products[label] = await createMinimumProduct(em, {
        sku: `I2853-${label}-${RUN}`,
        nameEn: `Basename ${RUN}`,
        namePl: `Basename ${RUN}`,
        channelIds: [channelId],
      });
    }
    // Written on the rows: the create route refuses a value outside the attribute set.
    await em
      .getConnection()
      .execute(
        `update products set attribute_values = jsonb_build_object(?::text, 'Matte${RUN}') where id in (${ids().map(() => '?').join(',')})`,
        [attributeKey, ...ids()],
      );
    for (const [label, product] of Object.entries(products)) {
      if (label === 'bare') continue;
      await setChannelStatus(em, product.id, [channelId], 'active');
      await setLanguageStatus(em, product.id, channelId, 'pl-PL', label === 'off' ? 'inactive' : 'active');
    }

    const field = `attribute:${attributeKey}`;
    const channel = { level: 'channel', channelId } as const;
    const language = { level: 'channel_language', channelId, languageCode: 'pl-PL' } as const;
    await setNameOverride(em, products['channel']!.id, channelId, null, `Channelname ${RUN}`);
    await setNameOverride(em, products['language']!.id, channelId, 'pl-PL', `Languagename ${RUN}`);
    await setNameOverride(em, products['both']!.id, channelId, null, `Channelname ${RUN}`);
    await setNameOverride(em, products['both']!.id, channelId, 'pl-PL', `Languagename ${RUN}`);
    await setNameOverride(em, products['off']!.id, channelId, 'pl-PL', `Languagename ${RUN}`);
    await seedScopedValues(em.fork(), products['channel']!.id, [{ field, scope: channel, value: `Gloss${RUN}` }]);
    await seedScopedValues(em.fork(), products['language']!.id, [{ field, scope: language, value: `Satin${RUN}` }]);
    await seedScopedValues(em.fork(), products['both']!.id, [
      { field, scope: channel, value: `Gloss${RUN}` },
      { field, scope: language, value: `Satin${RUN}` },
    ]);
  });

  afterAll(async () => {
    if (!h) return;
    await clearValueOverrides(h.em(), ids());
    await clearProductScopes(h.em(), ids());
    await setLanguages((await h.em().findOneOrFail(SalesChannel, { code: 'pl_retail' })).id, languagesBefore);
    // The attribute stays (a product references it), but stops being a filter.
    await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/catalog/attributes/${attributeKey}`,
      payload: { isFilterable: false, isSearchable: false },
      cookies: ADMIN,
    });
    await teardownBackendServer(h);
  });

  const get = async (path: string, q: string, languageCode: string): Promise<unknown> => {
    const res = await h.app.inject({
      method: 'GET',
      url: `${path}?q=${encodeURIComponent(q)}${path.endsWith('products') ? '&limit=50' : ''}`,
      headers: { 'x-sales-channel': 'pl_retail', 'accept-language': languageCode },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['x-search-backend']).toBe('postgres');
    return res.json();
  };
  const listed = async (q: string, languageCode: string): Promise<string[]> =>
    ((await get('/api/v1/catalog/products', q, languageCode)) as { data: Array<{ id: string }> }).data
      .map((p) => labelOf(p.id) ?? p.id)
      .sort();
  const counts = async (q: string, languageCode: string): Promise<Record<string, number>> => {
    const { data } = (await get('/api/v1/catalog/filters', q, languageCode)) as {
      data: Array<{ attributeKey: string; options?: Array<{ value: string; count: number }> }>;
    };
    const options = data.find((d) => d.attributeKey === attributeKey)?.options ?? [];
    return Object.fromEntries(options.map((o) => [o.value.replace(RUN, ''), o.count]));
  };

  it.each([
    // The Polish page: language value over channel value over the product's own; `off` is off in Polish.
    ['pl-PL', 'I2853-', ['bare', 'base', 'both', 'channel', 'language'], { Matte: 2, Gloss: 1, Satin: 2 }],
    ['pl-PL', 'Basename ', ['bare', 'base'], { Matte: 2 }],
    ['pl-PL', 'Channelname ', ['channel'], { Gloss: 1 }],
    ['pl-PL', 'Languagename ', ['both', 'language'], { Satin: 2 }],
    ['pl-PL', 'Matte', ['bare', 'base'], { Matte: 2 }],
    ['pl-PL', 'Gloss', ['channel'], { Gloss: 1 }],
    ['pl-PL', 'Satin', ['both', 'language'], { Satin: 2 }],
    // The English page: no language value applies, the channel's does.
    ['en-US', 'I2853-', ['bare', 'base', 'both', 'channel', 'language', 'off'], { Matte: 4, Gloss: 2 }],
    ['en-US', 'Basename ', ['bare', 'base', 'language', 'off'], { Matte: 4 }],
    ['en-US', 'Channelname ', ['both', 'channel'], { Gloss: 2 }],
    ['en-US', 'Languagename ', [], {}],
    ['en-US', 'Gloss', ['both', 'channel'], { Gloss: 2 }],
    ['en-US', 'Satin', [], {}],
  ])('%s, q=%s lists %j and counts %j', async (languageCode, term, shown, facet) => {
    // The products' own SKUs carry the run after the label, the names and values right after the term.
    const q = term === 'I2853-' ? term : `${term}${RUN}`;
    expect(await listed(q, languageCode)).toEqual(shown);
    expect(await counts(q, languageCode)).toEqual(facet);
  });
});
