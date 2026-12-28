import { describe, expect, it } from 'vitest';
import {
  PRODUCT_LIST_MAX_PAGE,
  PRODUCT_LIST_PAGE_MAX_LIMIT,
  productCountResponseSchema,
  productListPageInfoSchema,
  productListPageRefusals,
  productListPageSchema,
  productListQuerySchema,
} from './catalog.js';

/**
 * `specs/221-numbered-pagination/` — the storefront listing reads an optional `page`, answered by
 * position under the default ordering (`contracts/storefront-api.md` §1), and a product count read
 * answers how many products a listing shows (§2). Additive: a request without `page` parses as it
 * did (FR-040, FR-042, FR-045, FR-046, SC-006).
 */

const RANGE = 'must be an integer between 1 and 25000';
const DEFAULT_ORDER_ONLY = 'is available with the default ordering only';
const LIMIT_WITH_PAGE = 'must be at most 96 with page';
const A = '11111111-2222-4333-8444-555555555555';

function refusal(input: Record<string, unknown>): { path: PropertyKey[]; message: string }[] {
  const parsed = productListQuerySchema.safeParse(input);
  expect(parsed.success).toBe(false);
  return parsed.success ? [] : parsed.error.issues.map((i) => ({ path: i.path, message: i.message }));
}

describe('the published bounds (FR-040)', () => {
  it('are 25 000 pages and a limit of 96 beside a page', () => {
    expect(PRODUCT_LIST_MAX_PAGE).toBe(25000);
    expect(PRODUCT_LIST_PAGE_MAX_LIMIT).toBe(96);
  });
});

describe('productListPageSchema (FR-040)', () => {
  it('accepts 1 and 25 000, from the wire and as numbers', () => {
    expect(productListPageSchema.parse('1')).toBe(1);
    expect(productListPageSchema.parse('25000')).toBe(25000);
    expect(productListPageSchema.parse(7)).toBe(7);
  });

  it.each([
    ['0', '0'],
    ['-1', '-1'],
    ['1.5', '1.5'],
    ['25001', '25001'],
    ['a non-number', 'abc'],
    ['an empty value', ''],
    ['a repeated value', ['2', '3']],
  ])('refuses %s with the one range message', (_name, value) => {
    const parsed = productListPageSchema.safeParse(value);
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues.map((i) => i.message)).toEqual([RANGE]);
  });
});

describe('productListQuerySchema with page (FR-040, FR-042)', () => {
  it('reads page beside the default limit', () => {
    expect(productListQuerySchema.parse({ page: '3' })).toEqual({ page: 3, limit: 50 });
  });

  it.each(['0', '-1', '1.5', '25001', 'abc'])('refuses page=%s on path page', (page) => {
    expect(refusal({ page })).toEqual([{ path: ['page'], message: RANGE }]);
  });

  it.each([
    ['cursor', { cursor: 'eyJ4IjoxfQ' }],
    ['q', { q: 'drill' }],
    ['ids', { ids: A }],
    ['changedSince', { changedSince: '2026-12-01T00:00:00.000Z' }],
  ])('refuses page beside %s on path page', (name, extra) => {
    expect(refusal({ page: '2', ...extra })).toEqual([
      { path: ['page'], message: `cannot be combined with ${name}` },
    ]);
  });

  it.each(['name', '-name', 'price', '-price'])('refuses page beside sort=%s on path page', (sort) => {
    expect(refusal({ page: '2', sort })).toEqual([{ path: ['page'], message: DEFAULT_ORDER_ONLY }]);
  });

  it.each([
    ['minPrice', { minPrice: '10' }],
    ['maxPrice', { maxPrice: '10' }],
  ])('refuses page beside %s on path page', (_name, extra) => {
    expect(refusal({ page: '2', ...extra })).toEqual([{ path: ['page'], message: DEFAULT_ORDER_ONLY }]);
  });

  it('names the ordering once when both an ordering and a price bound are given', () => {
    expect(refusal({ page: '2', sort: 'price', minPrice: '1', maxPrice: '5' })).toEqual([
      { path: ['page'], message: DEFAULT_ORDER_ONLY },
    ]);
  });

  it('names every conflicting parameter, one issue each', () => {
    expect(refusal({ page: '2', cursor: 'c', q: 'drill' })).toEqual([
      { path: ['page'], message: 'cannot be combined with cursor' },
      { path: ['page'], message: 'cannot be combined with q' },
    ]);
  });

  it('accepts page with sort absent, relevance or -createdAt', () => {
    expect(productListQuerySchema.parse({ page: '2' })).toEqual({ page: 2, limit: 50 });
    expect(productListQuerySchema.parse({ page: '2', sort: 'relevance' })).toEqual({
      page: 2,
      limit: 50,
      sort: 'relevance',
    });
    expect(productListQuerySchema.parse({ page: '2', sort: '-createdAt' })).toEqual({
      page: 2,
      limit: 50,
      sort: '-createdAt',
    });
  });

  it('accepts page with category and attribute filters, which the route reads by hand', () => {
    const parsed = productListQuerySchema.safeParse({
      page: '2',
      'filter[category]': 'drills',
      'filter[attr.brand]': 'bosch',
    });
    expect(parsed.success).toBe(true);
  });

  it.each(['1', '24', '48', '96'])('accepts limit=%s beside page', (limit) => {
    expect(productListQuerySchema.parse({ page: '2', limit })).toEqual({ page: 2, limit: Number(limit) });
  });

  it.each(['97', '200'])('refuses limit=%s beside page on path limit, and accepts it without page', (limit) => {
    expect(refusal({ page: '2', limit })).toEqual([{ path: ['limit'], message: LIMIT_WITH_PAGE }]);
    expect(productListQuerySchema.parse({ limit })).toEqual({ limit: Number(limit) });
  });

  it('keeps the limit rule without page: 200 is the maximum, 201 is refused', () => {
    expect(productListQuerySchema.parse({ limit: '200' }).limit).toBe(200);
    expect(productListQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
  });
});

describe('productListPageRefusals — the refinement, for a hand parser (FR-042)', () => {
  it('answers nothing without a page, whatever else is present', () => {
    expect(productListPageRefusals({ cursor: 'c', q: 'x', sort: 'price', limit: 200 })).toEqual([]);
  });

  it('answers each refusal with its path and issue', () => {
    expect(
      productListPageRefusals({ page: 2, cursor: 'c', ids: [A], changedSince: 'x', maxPrice: 3, limit: 97 }),
    ).toEqual([
      { path: 'page', issue: 'cannot be combined with cursor' },
      { path: 'page', issue: 'cannot be combined with ids' },
      { path: 'page', issue: 'cannot be combined with changedSince' },
      { path: 'page', issue: DEFAULT_ORDER_ONLY },
      { path: 'limit', issue: LIMIT_WITH_PAGE },
    ]);
  });

  it('answers nothing for an admissible page request', () => {
    expect(productListPageRefusals({ page: 2, sort: '-createdAt', limit: 96 })).toEqual([]);
    expect(productListPageRefusals({ page: 2 })).toEqual([]);
  });
});

describe('the answers (FR-041, FR-046)', () => {
  it('productListPageInfoSchema round-trips a page and its size, and refuses a zero', () => {
    const info = { page: 3, pageSize: 24 };
    expect(productListPageInfoSchema.parse(info)).toEqual(info);
    expect(productListPageInfoSchema.safeParse({ page: 0, pageSize: 24 }).success).toBe(false);
    expect(productListPageInfoSchema.safeParse({ page: 1, pageSize: 0 }).success).toBe(false);
  });

  it('productCountResponseSchema round-trips a count and null, and refuses a negative or fractional one', () => {
    expect(productCountResponseSchema.parse({ totalItems: 3000 })).toEqual({ totalItems: 3000 });
    expect(productCountResponseSchema.parse({ totalItems: 0 })).toEqual({ totalItems: 0 });
    expect(productCountResponseSchema.parse({ totalItems: null })).toEqual({ totalItems: null });
    expect(productCountResponseSchema.safeParse({ totalItems: -1 }).success).toBe(false);
    expect(productCountResponseSchema.safeParse({ totalItems: 1.5 }).success).toBe(false);
    expect(productCountResponseSchema.safeParse({}).success).toBe(false);
  });
});

describe("without page, today's query (SC-006)", () => {
  it('parses to exactly the object it parsed to before', () => {
    expect(productListQuerySchema.parse({ q: 'bolt', sort: 'name' })).toEqual({ q: 'bolt', sort: 'name', limit: 50 });
    expect(productListQuerySchema.parse({ cursor: 'c', sort: 'price', minPrice: '1' })).toEqual({
      cursor: 'c',
      sort: 'price',
      minPrice: 1,
      limit: 50,
    });
    expect('page' in productListQuerySchema.parse({})).toBe(false);
  });
});
