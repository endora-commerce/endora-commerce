import { describe, expect, it } from 'vitest';
import { ANONYMOUS_PRODUCT_AUDIENCE, ERROR_CODES, type CatalogProductReadPort } from '@endora-commerce/contracts';
import {
  buildFilterExpression,
  SearchBackendUnavailable,
  SearchQueryService,
} from './search-query.service.js';

/**
 * T068 — pure-unit tests on the filter/sort translator and the
 * reserved-fallback contract. Doesn't touch the DB or Meilisearch.
 */

describe('buildFilterExpression', () => {
  it('returns the empty list when nothing was supplied', () => {
    expect(buildFilterExpression({})).toEqual([]);
  });

  it('emits a category equality clause', () => {
    expect(
      buildFilterExpression({ categorySlug: 'screws' }),
    ).toEqual(['categorySlugs = "screws"']);
  });

  it('OR-joins multiple values for the same attribute', () => {
    expect(
      buildFilterExpression({ attributeFilters: { color: ['red', 'blue'] } }),
    ).toEqual(['(attributes.color = "red" OR attributes.color = "blue")']);
  });

  it('AND-joins separate attribute keys', () => {
    expect(
      buildFilterExpression({
        attributeFilters: { color: ['red'], material: ['steel'] },
      }),
    ).toEqual([
      '(attributes.color = "red")',
      '(attributes.material = "steel")',
    ]);
  });

  it('escapes embedded double quotes in values', () => {
    expect(
      buildFilterExpression({ attributeFilters: { name: ['a "quoted" thing'] } }),
    ).toEqual(['(attributes.name = "a \\"quoted\\" thing")']);
  });

  // Issue #687 — a value is always one literal. A trailing backslash used to
  // escape the closing quote, so `abc\` turned the clause into a parse error.
  it('escapes a backslash before a double quote in values (issue #687)', () => {
    expect(
      buildFilterExpression({ attributeFilters: { series: ['abc\\'] } }),
    ).toEqual(['(attributes.series = "abc\\\\")']);
    expect(
      buildFilterExpression({ attributeFilters: { series: ['a\\"b'] } }),
    ).toEqual(['(attributes.series = "a\\\\\\"b")']);
    expect(
      buildFilterExpression({ attributeFilters: { series: ['x" OR categorySlugs = "y'] } }),
    ).toEqual(['(attributes.series = "x\\" OR categorySlugs = \\"y")']);
  });

  it('escapes a backslash in the category slug (issue #687)', () => {
    expect(buildFilterExpression({ categorySlug: 'tools\\' })).toEqual([
      'categorySlugs = "tools\\\\"',
    ]);
  });

  it.each([
    'x = 1 OR categorySlugs',
    'color)',
    'color"',
    'color OR attributes.secret',
    'Color',
    'a.b',
    'a-b',
    '1abc',
    `a${'b'.repeat(64)}`,
    '',
  ])('refuses the hostile attribute key %j as not filterable (issue #687)', (key) => {
    let thrown: unknown;
    try {
      buildFilterExpression({ attributeFilters: { [key]: ['red'] } });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toMatchObject({ statusCode: 400, code: ERROR_CODES.FILTER_NOT_ALLOWED });
  });

  it('accepts every key the attribute creation rule admits, up to its 64 characters', () => {
    const longest = `a${'b'.repeat(63)}`;
    expect(buildFilterExpression({ attributeFilters: { [longest]: ['x'], a1_b: ['y'] } })).toEqual([
      `(attributes.${longest} = "x")`,
      '(attributes.a1_b = "y")',
    ]);
  });
});

/**
 * `buildSort` is covered by `search-sort-attributes.test.ts` (issue #287),
 * where the translation is asserted against the `SORTABLE_ATTRIBUTES`
 * declaration it has to agree with. The block that lived here asserted the
 * translation alone — including `-createdAt` → `updatedAt:desc`, a field no
 * index had ever been told it could sort on — which is how three sorts that
 * failed on the live engine kept a green unit test.
 */

describe('SearchQueryService — reserved-fallback contract', () => {
  it('throws SearchBackendUnavailable when Meilisearch is unreachable', async () => {
    // The hydration never runs: the service uses the resolved channel from the
    // context (no channel query) and proceeds to the Meilisearch call, which
    // fails fast against a port nothing is listening on. Issue #153 replaced
    // the stub `EntityManager` this used to take with `catalog`'s product read
    // port; it stays unexercised for the same reason.
    const productsPort = {
      findByIds: async (): Promise<never[]> => [],
    } as unknown as CatalogProductReadPort;
    const service = new SearchQueryService(productsPort, undefined, {
      meilisearchHost: 'http://127.0.0.1:1',
      meilisearchApiKey: '',
    });
    await expect(
      service.listProducts(
        { limit: 10 },
        {
          audience: ANONYMOUS_PRODUCT_AUDIENCE,
          resolvedChannel: {
            id: '00000000-0000-4000-8000-000000000000',
            code: 'test',
            defaultCurrency: 'PLN',
            defaultLanguage: 'en-US',
          },
        },
      ),
    ).rejects.toThrow(SearchBackendUnavailable);
  });
});

/**
 * Issue #1380 — a category page's facet counts are its own result set's: the
 * ids `matchingProductIds` answers for a text query are cut from the category
 * the listing is narrowed to, so the 1000-id ceiling applies inside that
 * category and not across the catalogue. Attribute filters are never sent:
 * the disjunctive counts need every option of a selected facet.
 */
describe('SearchQueryService.matchingProductIds — the category narrowing', () => {
  function serviceRecordingFilters(): { service: SearchQueryService; filters: unknown[] } {
    const filters: unknown[] = [];
    const productsPort = { findByIds: async (): Promise<never[]> => [] } as unknown as CatalogProductReadPort;
    const service = new SearchQueryService(productsPort, undefined, {
      meilisearchHost: 'http://127.0.0.1:1',
      meilisearchApiKey: '',
    });
    // The engine stands in for its client: what is asserted is the expression sent.
    (service as unknown as { client: unknown }).client = {
      index: () => ({
        search: async (_q: string, options: { filter?: unknown }) => {
          filters.push(options.filter);
          return { hits: [{ id: 'p-1' }] };
        },
      }),
    };
    return { service, filters };
  }

  const ctx = {
    audience: ANONYMOUS_PRODUCT_AUDIENCE,
    resolvedChannel: {
      id: '00000000-0000-4000-8000-000000000000',
      code: 'test',
      defaultCurrency: 'PLN',
      defaultLanguage: 'en-US',
    },
  };

  it('S1 — sends the category clause beside the availability filter', async () => {
    const { service, filters } = serviceRecordingFilters();
    expect(await service.matchingProductIds({ q: 'bearing', categorySlug: 'screws' }, ctx)).toEqual(['p-1']);
    expect(filters[0]).toEqual(expect.arrayContaining(['categorySlugs = "screws"']));
  });

  it('sends no category clause when none is named, and never an attribute clause', async () => {
    const { service, filters } = serviceRecordingFilters();
    await service.matchingProductIds(
      { q: 'bearing', attributeFilters: { color: ['red'] } } as unknown as { q: string },
      ctx,
    );
    const sent = filters[0] as string[];
    expect(sent.some((clause) => clause.startsWith('categorySlugs'))).toBe(false);
    expect(sent.some((clause) => clause.includes('attributes.color'))).toBe(false);
  });
});
