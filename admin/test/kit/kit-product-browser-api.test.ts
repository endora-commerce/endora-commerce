import { describe, expect, it } from 'vitest';

// Not on the kit's barrel: the path builder is the dialog's own, read from source as
// `products-list-archived.test.tsx` does.
const { buildProductBrowserPath } = await import(
  '../../../packages/admin-kit/src/components/product-browser/product-browser-api'
);

/**
 * `specs/208-quote-line-editing/` contracts/catalog.md §3 — the product browser's list request
 * serialises `attributeFilters` as repeatable `filter[attr.<key>]=<value>` parameters, after
 * every parameter it sent before, whatever the attribute's level: the level is the server's
 * business, so the client never sends it.
 */

const PATH = '/api/v1/admin/catalog/products';
const BASE = { page: 0, pageSize: 10, status: 'active' as const, type: null, q: '' };

describe('buildProductBrowserPath — attributeFilters', () => {
  it('is unchanged without attributeFilters, or with none set', () => {
    expect(buildProductBrowserPath(BASE)).toBe(`${PATH}?page=0&pageSize=10&status=active`);
    expect(buildProductBrowserPath({ ...BASE, attributeFilters: {} })).toBe(`${PATH}?page=0&pageSize=10&status=active`);
    expect(buildProductBrowserPath({ ...BASE, attributeFilters: { color: [] } })).toBe(
      `${PATH}?page=0&pageSize=10&status=active`,
    );
  });

  it('repeats filter[attr.<key>] per value, after q, keys in insertion order', () => {
    const path = buildProductBrowserPath({
      ...BASE,
      q: ' jacket ',
      type: 'simple',
      attributeFilters: { color: ['red', 'blue'], size: ['L'] },
    });
    expect(path).toBe(
      `${PATH}?page=0&pageSize=10&status=active&type=simple&q=jacket` +
        '&filter%5Battr.color%5D=red&filter%5Battr.color%5D=blue&filter%5Battr.size%5D=L',
    );
    const params = new URLSearchParams(path.split('?')[1]);
    expect(params.getAll('filter[attr.color]')).toEqual(['red', 'blue']);
    expect(params.getAll('filter[attr.size]')).toEqual(['L']);
  });

  it('drops empty and repeated values, and encodes what it sends', () => {
    const path = buildProductBrowserPath({
      ...BASE,
      status: 'archived',
      attributeFilters: { 'pattern': ['a&b', '', 'a&b', 'c d'], waterproof: ['true'] },
    });
    const params = new URLSearchParams(path.split('?')[1]);
    expect(params.get('archived')).toBe('only');
    expect(params.getAll('filter[attr.pattern]')).toEqual(['a&b', 'c d']);
    expect(params.getAll('filter[attr.waterproof]')).toEqual(['true']);
    expect(path).not.toContain('a&b');
  });
});

/**
 * Review fix round 1 (finding 7) — the exact query string the picker sends, pinned here and in
 * `backend/test/contract/catalog/products-admin-list-filters.test.ts`, which proves the admin product
 * list parses it to the same filters. admin-kit is not a dependency the backend suite can import, so
 * the two suites share the literal: a change to either side reds one of them.
 */
describe('buildProductBrowserPath — the string the admin list parses (pinned in the backend suite)', () => {
  it('several keys, several values, and a key and values that need encoding', () => {
    expect(
      buildProductBrowserPath({
        page: 0,
        pageSize: 25,
        status: 'all',
        type: null,
        q: '',
        attributeFilters: { t208qs_brand: ['Acme & Co', 'Zażółć 50%'], t208qs_size: ['L', 'x+y=z/?#'] },
      }),
    ).toBe(
      `${PATH}?page=0&pageSize=25` +
        '&filter%5Battr.t208qs_brand%5D=Acme+%26+Co&filter%5Battr.t208qs_brand%5D=Za%C5%BC%C3%B3%C5%82%C4%87+50%25' +
        '&filter%5Battr.t208qs_size%5D=L&filter%5Battr.t208qs_size%5D=x%2By%3Dz%2F%3F%23',
    );
    expect(
      buildProductBrowserPath({ page: 0, pageSize: 25, status: 'all', type: null, q: '', attributeFilters: { 'größe x': ['a b'] } }),
    ).toBe(`${PATH}?page=0&pageSize=25&filter%5Battr.gr%C3%B6%C3%9Fe+x%5D=a+b`);
  });
});
