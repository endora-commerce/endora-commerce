import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { parseListingFilterQuery } from './listing-filter-query.js';

/**
 * Issue #1380 — the narrowing part of the listing's query string, read by one
 * parser for `GET /catalog/products` and `GET /catalog/filters`, so the counts
 * and the list they sit beside are asked the same question.
 */

describe('parseListingFilterQuery', () => {
  it('reads nothing from a query that names no filter', () => {
    expect(parseListingFilterQuery({})).toEqual({});
  });

  it('P1 — a repeated `filter[attr.<key>]` is one key with every value', () => {
    expect(
      parseListingFilterQuery({ 'filter[attr.color]': ['red', 'blue'], 'filter[attr.size]': 'M' }),
    ).toEqual({ attributeFilters: { color: ['red', 'blue'], size: ['M'] } });
  });

  it('P2 — `filter[category]` is the category slug', () => {
    expect(parseListingFilterQuery({ 'filter[category]': 'bearings' })).toEqual({
      categorySlug: 'bearings',
    });
  });

  it('P3 — a key no attribute could have is refused as not filterable', () => {
    let thrown: unknown;
    try {
      parseListingFilterQuery({ 'filter[attr.x = 1 OR categorySlugs]': 'y' });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(HttpError);
    expect((thrown as HttpError).statusCode).toBe(400);
    expect((thrown as HttpError).code).toBe(ERROR_CODES.FILTER_NOT_ALLOWED);
  });

  it('P4 — every other parameter is not this parser’s', () => {
    expect(
      parseListingFilterQuery({
        q: 'bearing',
        limit: '24',
        sort: 'name',
        cursor: 'abc',
        minPrice: '10',
        'filter[unknown]': 'x',
        'filter[attr.color]': 'red',
      }),
    ).toEqual({ attributeFilters: { color: ['red'] } });
  });
});
