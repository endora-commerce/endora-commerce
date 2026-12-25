import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANONYMOUS_PRODUCT_AUDIENCE, attributeScopeSet, type AttributeValueType, type ScopeLevel } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { assignCategoriesToRestrictedChannels } from '../../helpers/category-channel-assignment.js';
import { createMinimumProduct, minimumFixtureRun } from '../../helpers/order-minimum-fixture.js';
import {
  clearProductScopes,
  clearValueOverrides,
  setChannelAudience,
  setChannelStatus,
  setGlobalWindow,
  setLanguageStatus,
} from '../../helpers/product-scope-fixture.js';
import { tapStatements } from '../../helpers/statement-tap.js';
import { countFacets } from '../../../../packages/modules/catalog/src/backend/services/facet-count-reference.testing.js';
import type { CatalogQueryContext, CatalogQueryService } from '../../../../packages/modules/catalog/src/backend/services/catalog-query.service.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import {
  effectiveAttributeValues,
  loadChannelOverridesByProduct,
} from '../../../../packages/modules/catalog/src/backend/services/storefront-value-overrides.js';

/**
 * Issue #2853 — the filter counts are one SQL statement. Over a generated catalogue it must answer
 * what the in-memory reference answers, and beside every option it must show the number of
 * products the listing gives once that option is chosen.
 *
 * The values are written as JSON text, so the ones JavaScript would not write are there too: a
 * trailing zero, a number beyond a double, text in a number attribute.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const SIGNED_IN = { b2b_session: 'stub-customer-session' };

const POOLS = {
  text: ['"Red"', '"red"', '" Red"', '"Red "', '1', '1.0', '"1"', 'true', '"true"', '""', '1e21', '1e-7', '"\\u00e9"', '"e\\u0301"', '"a,b"', '{"a":1}', 'null', null],
  tags: ['["a","b"]', '["a","a"]', '["A"]', '[1,"1",1.0]', '["b"]', '[]', '"a"', '[" a"]', '[true]', 'null', null],
  flag: ['true', 'false', '"true"', 'null', null],
  num: ['3', '3.50', '"12"', '" 7 "', '"abc"', '"0x10"', '"5."', '"1e2"', '1e400', '-1e400', '1e-400', '"2024-01-31"', '"999999999999999999999999999999999999999999"', '[8]', '{"a":1}', '"+4.25"', 'null', null],
  price: ['19.99', '20.00', '"5.50"', 'null', null],
} as const;
type Kind = keyof typeof POOLS;
const KINDS = Object.keys(POOLS) as Kind[];
const VALUE_TYPES: Record<Kind, AttributeValueType> = {
  text: 'string',
  tags: 'multiselect',
  flag: 'boolean',
  num: 'number',
  price: 'price',
};
/** Values only another channel holds. */
const FOREIGN: Record<Kind, string> = { text: '"FOREIGN"', tags: '["FOREIGN"]', flag: '"FOREIGN"', num: '-666666', price: '666666' };
/** What the list attribute's definition offers; `zz` is on no product. */
const TAG_OPTIONS = ['a', 'b', '1', 'zz'];
const VISIBLE = 72;

/** A fixed sequence (mulberry32), so a failure names the same catalogue every run. */
function sequence(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Definition {
  attributeKey: string;
  options?: Array<{ value: string; count: number }>;
  range?: { min: number; max: number };
}

describe('filter counts in SQL against the in-memory rule and the listing [integration]', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  const PREFIX = `I2853G-${RUN}-`;
  const CATEGORY = `i2853g-${RUN}`;
  const keyOf = (kind: Kind) => `i2853g_${kind}_${RUN}`;
  const ids: string[] = [];
  const hidden: Record<string, string> = {};
  let channelId = '';
  let otherChannelId = '';
  let languagesBefore: unknown;
  const attributes = KINDS.map((kind) => ({
    key: keyOf(kind),
    valueType: VALUE_TYPES[kind],
    scopeLevels: [] as readonly ScopeLevel[],
    ...(kind === 'tags' ? { options: TAG_OPTIONS.map((value) => ({ value })) } : {}),
  }));

  const setLanguages = (languages: unknown) =>
    h.em().execute(`update sales_channels set languages = ?::jsonb where id = ?`, [JSON.stringify(languages), channelId]);

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    channelId = (await em.findOneOrFail(SalesChannel, { code: 'pl_retail' })).id;
    [{ languages: languagesBefore }] = await em.execute<[{ languages: unknown }]>(
      `select languages from sales_channels where id = ?`,
      [channelId],
    );
    await setLanguages(['pl-PL', 'en-US']);
    [{ id: otherChannelId }] = await em.execute<[{ id: string }]>(`select id from sales_channels where id <> ? order by code limit 1`, [channelId]);
    for (const kind of KINDS) {
      // The flag stays Global only: one attribute of the statement reads no override.
      const scopable = kind !== 'flag';
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/catalog/attributes',
        payload: {
          key: keyOf(kind),
          label: { 'en-US': kind, 'pl-PL': kind },
          valueType: VALUE_TYPES[kind],
          isSearchable: false,
          isFilterable: true,
          isVariantAxis: false,
          isVisibleOnProductPage: false,
          scopable,
          ...(kind === 'tags' ? { options: TAG_OPTIONS.map((value) => ({ value, labelDefault: value })) } : {}),
        },
        cookies: ADMIN,
      });
      expect(res.statusCode, res.body).toBe(201);
      attributes.find((a) => a.key === keyOf(kind))!.scopeLevels = attributeScopeSet({
        scopable,
        valueType: VALUE_TYPES[kind],
      });
    }
    const [category] = await em.execute<[{ id: string }]>(
      `insert into categories (id, slug, name, sort_order, is_active, created_at, updated_at)
       values (gen_random_uuid(), ?, ?::jsonb, 0, true, now(), now()) returning id`,
      [CATEGORY, JSON.stringify({ 'en-US': CATEGORY })],
    );
    // `pl_retail` shows only the categories assigned to it (issue #2680).
    await assignCategoriesToRestrictedChannels(em, [category.id]);

    const random = sequence(2853);
    const pick = <T,>(pool: readonly T[]): T => pool[Math.floor(random() * pool.length)]!;
    const add = async (label: string, values: Partial<Record<Kind, string | null>>, channels = [channelId]) => {
      const product = await createMinimumProduct(em, {
        sku: `${PREFIX}${label}`,
        nameEn: label,
        namePl: label,
        channelIds: channels,
      });
      ids.push(product.id);
      const entries = KINDS.filter((k) => values[k] != null).map((k) => `${JSON.stringify(keyOf(k))}:${values[k]!}`);
      await em.execute(`update products set attribute_values = ?::jsonb where id = ?`, [`{${entries.join(',')}}`, product.id]);
      return product.id;
    };
    const override = (id: string, kind: Kind, language: string | null, value: string, channel = channelId) =>
      em.execute(
        `insert into product_value_overrides (id, product_id, attribute_key, channel_id, language_code, value, created_at, updated_at)
         values (gen_random_uuid(), ?, ?, ?, ?, ?::jsonb, now(), now())`,
        [id, keyOf(kind), channel, language, `{"v":${value}}`],
      );

    for (let i = 0; i < VISIBLE; i++) {
      const id = await add(`v${String(i).padStart(2, '0')}`, Object.fromEntries(KINDS.map((k) => [k, pick<string | null>(POOLS[k])])));
      for (const kind of KINDS) {
        // An override of the flag is written too: a Global-only attribute must not read it.
        if (random() < 0.25) await override(id, kind, null, pick<string | null>(POOLS[kind]) ?? 'null');
        if (random() < 0.25) await override(id, kind, 'pl-PL', pick<string | null>(POOLS[kind]) ?? 'null');
        if (random() < 0.15) await override(id, kind, 'en-US', pick<string | null>(POOLS[kind]) ?? 'null');
        // Another channel's value, which nothing here may show.
        if (random() < 0.25) await override(id, kind, null, FOREIGN[kind], otherChannelId);
        if (random() < 0.25) await override(id, kind, 'pl-PL', FOREIGN[kind], otherChannelId);
      }
      if (i % 3 === 0) {
        await em.execute(`insert into product_categories (product_id, category_id) values (?, ?)`, [id, category.id]);
      }
    }

    // Hidden from an anonymous visitor, each for its own reason and with values nothing else has.
    const OFF = { text: '"HIDDEN"', tags: '["HIDDEN"]', flag: '"HIDDEN"', num: '-777777', price: '777777' };
    for (const reason of ['inactive', 'language', 'channel', 'organization', 'loggedIn', 'channelAudience', 'window', 'archived', 'deleted']) {
      hidden[reason] = await add(`h-${reason}`, OFF, reason === 'channel' ? [] : [channelId]);
      await override(hidden[reason]!, 'num', null, '888888');
      await em.execute(`insert into product_categories (product_id, category_id) values (?, ?)`, [hidden[reason]!, category.id]);
    }
    const own = (reason: string, sql: string, params: unknown[] = []) =>
      em.execute(`update products set ${sql} where id = ?`, [...params, hidden[reason]!]);
    await setChannelStatus(em, hidden['inactive']!, [channelId], 'inactive');
    for (const language of ['pl-PL', 'en-US']) {
      await setLanguageStatus(em, hidden['language']!, channelId, language, 'inactive');
    }
    await own('organization', `allowed_organization_ids = ?::jsonb`, [JSON.stringify([TEST_ORGANIZATION_ID])]);
    await own('loggedIn', `visibility = 'logged_in_only'`);
    await setChannelAudience(em, hidden['channelAudience']!, [channelId], {
      visibility: 'organization_restricted',
      allowedOrganizationIds: [],
    });
    await setGlobalWindow(em, hidden['window']!, { from: null, until: new Date('2020-01-01T00:00:00Z') });
    await own('archived', `archived_at = now()`);
    await own('deleted', `deleted_at = now()`);
  }, 240_000);

  afterAll(async () => {
    if (!h) return;
    await clearValueOverrides(h.em(), ids);
    await clearProductScopes(h.em(), ids);
    // Nothing of the odd values stays for another file to read.
    await h.em().execute(
      `update products set attribute_values = '{}'::jsonb, deleted_at = now() where id in (${ids.map(() => '?').join(',')})`,
      ids,
    );
    await setLanguages(languagesBefore);
    for (const kind of KINDS) {
      await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/catalog/attributes/${keyOf(kind)}`,
        payload: { isFilterable: false },
        cookies: ADMIN,
      });
    }
    await teardownBackendServer(h);
  });

  type Selection = Partial<Record<Kind, string[]>>;
  interface Ask {
    language: string;
    selected?: Selection;
    category?: boolean;
    /** One product by its SKU; the whole catalogue of the run otherwise. */
    label?: string;
    cookies?: Record<string, string>;
  }

  const get = async <T,>(path: string, ask: Ask, extra: Record<string, string> = {}): Promise<T> => {
    const query = new URLSearchParams({ q: `${PREFIX}${ask.label ?? ''}`, ...extra });
    if (ask.category === true) query.set('filter[category]', CATEGORY);
    for (const [kind, values] of Object.entries(ask.selected ?? {})) {
      for (const value of values) query.append(`filter[attr.${keyOf(kind as Kind)}]`, value);
    }
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/${path}?${query.toString()}`,
      headers: { 'x-sales-channel': 'pl_retail', 'accept-language': ask.language },
      ...(ask.cookies ? { cookies: ask.cookies } : {}),
    });
    expect(res.statusCode, `${query.toString()}: ${res.body}`).toBe(200);
    expect(res.headers['x-search-backend']).toBe('postgres');
    return res.json() as T;
  };
  const listed = async (ask: Ask): Promise<string[]> => {
    const page = await get<{ data: Array<{ id: string }>; pagination: { hasMore: boolean } }>('products', ask, { limit: '100' });
    expect(page.pagination.hasMore).toBe(false);
    return page.data.map((p) => p.id);
  };
  const facets = async (ask: Ask): Promise<Record<string, unknown>> => {
    const { data } = await get<{ data: Definition[] }>('filters', ask);
    return byKind(data);
  };
  const byKind = (data: Definition[]): Record<string, unknown> =>
    Object.fromEntries(
      KINDS.flatMap((kind) => {
        const def = data.find((d) => d.attributeKey === keyOf(kind));
        if (def === undefined) return [];
        return [[kind, def.options ? { options: def.options.map(({ value, count }) => ({ value, count })) } : { range: def.range }]];
      }),
    );
  /** The reference over what the listing shows with nothing selected, or over those of them `named`. */
  const expected = async (ask: Ask, named?: readonly string[]): Promise<Record<string, unknown>> => {
    const shown = (await listed({ ...ask, selected: {} })).filter((id) => named === undefined || named.includes(id));
    const em = h.em();
    const rows = await em.execute<Array<{ id: string; bag: string }>>(
      `select id, attribute_values::text as bag from products where id in (${shown.map(() => '?').join(',')})`,
      shown,
    );
    const overrides = await loadChannelOverridesByProduct(em, shown, channelId);
    const levels = new Map(attributes.map((a) => [a.key, a.scopeLevels]));
    const products = await Promise.all(
      rows.map((row) =>
        effectiveAttributeValues(
          JSON.parse(row.bag) as Record<string, unknown>,
          overrides.get(row.id),
          { channelId, languageCode: ask.language },
          async () => levels,
        ),
      ),
    );
    const selected = Object.fromEntries(Object.entries(ask.selected ?? {}).map(([k, v]) => [keyOf(k as Kind), v]));
    const counted = countFacets(attributes, products, selected);
    return Object.fromEntries(KINDS.flatMap((k) => (counted.has(keyOf(k)) ? [[k, counted.get(keyOf(k))]] : [])));
  };

  const SELECTIONS: Array<[string, Selection]> = [
    ['nothing', {}],
    ['one text', { text: ['1'] }],
    ['two texts', { text: ['Red', 'red'] }],
    ['a list item', { tags: ['a'] }],
    ['a number', { num: ['3.5', '3', '12'] }],
    ['a flag and a list', { flag: ['true'], tags: ['a', '1'] }],
    ['three facets', { flag: ['true', 'false'], tags: ['a', 'b', 'A', '1'], price: ['19.99', '20', '5.50'] }],
    ['values nobody carries', { text: ['nobody'], tags: ['zz', 'not an option'], flag: ['true'] }],
  ];

  it.each(
    SELECTIONS.flatMap(([name, selected]) =>
      ['pl-PL', 'en-US'].flatMap((language) =>
        [false, true].map((category) => [name, language, category, selected] as const),
      ),
    ),
  )('counts as the rule does: %s, %s, category %s', async (_name, language, category, selected) => {
    const ask: Ask = { language, category, selected };
    expect(await facets(ask)).toEqual(await expected(ask));
  });

  it('reads every product’s values as the rule does, one product at a time', async () => {
    // Over the whole catalogue one huge number is a range's bound and hides how the rest are read.
    const ranges = new Set<string>();
    for (let i = 0; i < VISIBLE; i++) {
      const ask: Ask = { language: 'pl-PL', label: `v${String(i).padStart(2, '0')}` };
      const answer = await facets(ask);
      expect(answer, ask.label).toEqual(await expected(ask));
      ranges.add(JSON.stringify(answer['num']));
    }
    expect(ranges.size).toBeGreaterThan(8);
  }, 60_000);

  it('answers one row per distinct value, and no product row', async () => {
    const counting: string[] = [];
    const untap = tapStatements(h.em(), ({ text }) => {
      if (text.includes('group by grouping sets')) counting.push(text);
    });
    await facets({ language: 'pl-PL', selected: { flag: ['true', 'false'] } });
    untap();
    expect(counting).toHaveLength(1);
    const rows = await h.em().execute<Array<{ k: number; v: string; n: number }>>(counting[0]!);
    expect(new Set(rows.map(({ k, v }) => `${k}:${v}`)).size).toBe(rows.length);
    expect(Math.max(...rows.map(({ n }) => n))).toBeGreaterThan(5);
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(['k', 'n', 'v']);
  });

  it('counts as the rule does over the products a search index named', async () => {
    const service = (h.container.cradle as unknown as { catalogQueryPort: CatalogQueryService }).catalogQueryPort;
    const context: CatalogQueryContext = {
      resolvedChannel: { id: channelId, code: 'pl_retail', defaultCurrency: 'PLN', defaultLanguage: 'pl-PL', languages: ['pl-PL', 'en-US'] },
      audience: ANONYMOUS_PRODUCT_AUDIENCE,
      preferredLanguage: 'pl-PL',
    };
    const shown = await listed({ language: 'pl-PL' });
    // Every second product, and two a visitor may not see: the index is not the judge of that.
    const named = [...shown.filter((_, i) => i % 2 === 0), hidden['inactive']!, hidden['organization']!];
    for (const [, selected] of SELECTIONS) {
      const attributeFilters = Object.fromEntries(Object.entries(selected).map(([k, v]) => [keyOf(k as Kind), v]));
      const counted = await service.getFilterDefinitions(context, { ids: named, attributeFilters });
      expect(byKind(counted as Definition[])).toEqual(await expected({ language: 'pl-PL', selected }, named));
    }
  });

  it('counts as the rule does for a signed-in buyer, who sees more', async () => {
    const ask: Ask = { language: 'pl-PL', cookies: SIGNED_IN };
    const shown = await listed(ask);
    expect(shown).toContain(hidden['organization']);
    expect(shown).toContain(hidden['loggedIn']);
    expect(await facets(ask)).toEqual(await expected(ask));
  });

  it('a hidden product adds to no count, makes no option and moves no bound', async () => {
    for (const language of ['pl-PL', 'en-US']) {
      const shown = await listed({ language });
      expect(shown).toHaveLength(VISIBLE);
      for (const [reason, id] of Object.entries(hidden)) expect(shown, reason).not.toContain(id);
      const answer = JSON.stringify(await facets({ language }));
      expect(answer).not.toContain('HIDDEN');
      expect(answer).not.toMatch(/777777|888888/);
      expect(answer).not.toMatch(/FOREIGN|666666/);
    }
  });

  it.each([
    ['nothing', {}],
    ['a flag', { flag: ['true'] }],
    ['a list and a price', { tags: ['a', 'b', '1'], price: ['19.99', '5.50'] }],
  ] as Array<[string, Selection]>)(
    'shows beside each option what the listing gives once it is chosen: %s',
    async (_name, selected) => {
      const ask: Ask = { language: 'pl-PL', selected };
      const answer = (await facets(ask)) as Record<Kind, { options?: Array<{ value: string; count: number }> }>;
      let checked = 0;
      for (const kind of KINDS) {
        for (const { value, count } of answer[kind]?.options ?? []) {
          const chosen = await listed({ ...ask, selected: { ...selected, [kind]: [value] } });
          expect(chosen.length, `${kind}=${JSON.stringify(value)}`).toBe(count);
          checked += 1;
        }
      }
      expect(checked).toBeGreaterThan(5);
    },
  );
});
