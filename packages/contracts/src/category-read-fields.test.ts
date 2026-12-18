import { describe, expect, it } from 'vitest';
import { categoryNodeSchema, productDetailSchema } from './catalog.js';

/**
 * Feature 214 (`specs/214-category-url-keys/` T005, T006; `contracts/storefront-api.md` §3) — the
 * storefront read shapes **add** `urlKey` (the effective key at the request's channel and language)
 * and `path` (`categoryLogicalPath(urlKey)`, unprefixed) and keep `slug` as the Global key.
 */

const ID = '00000000-0000-4000-8000-0000000000a1';
const CHILD = '00000000-0000-4000-8000-0000000000a2';

const node = {
  id: ID,
  name: 'Drills',
  slug: 'drills',
  urlKey: 'wiertarki',
  path: '/c/wiertarki',
  sortOrder: 0,
  productCount: 2,
  children: [
    { id: CHILD, name: 'Cordless', slug: 'cordless', urlKey: 'cordless', path: '/c/cordless', sortOrder: 0, productCount: 1, children: [] },
  ],
};

describe('categoryNodeSchema — slug stays the Global key, urlKey and path are added', () => {
  it('accepts a node with slug, urlKey and path, and keeps the three distinct', () => {
    const parsed = categoryNodeSchema.parse(node);
    expect(parsed.slug).toBe('drills');
    expect(parsed.urlKey).toBe('wiertarki');
    expect(parsed.path).toBe('/c/wiertarki');
    expect(parsed.children[0]!.path).toBe('/c/cordless');
  });

  it.each(['urlKey', 'path', 'slug'] as const)('requires %s', (field) => {
    const { [field]: _dropped, ...rest } = node;
    expect(categoryNodeSchema.safeParse(rest).success).toBe(false);
  });

  it('requires urlKey and path on every child too', () => {
    const { urlKey: _u, ...child } = node.children[0]!;
    expect(categoryNodeSchema.safeParse({ ...node, children: [child] }).success).toBe(false);
  });
});

describe('productDetailSchema.categories[] — the same two fields beside slug', () => {
  const categories = productDetailSchema.shape.categories;

  it('accepts slug, urlKey and path', () => {
    expect(categories.parse([{ id: ID, name: 'Drills', slug: 'drills', urlKey: 'wiertarki', path: '/c/wiertarki' }])).toEqual([
      { id: ID, name: 'Drills', slug: 'drills', urlKey: 'wiertarki', path: '/c/wiertarki' },
    ]);
  });

  it.each(['urlKey', 'path'] as const)('requires %s', (field) => {
    const entry: Record<string, string> = { id: ID, name: 'Drills', slug: 'drills', urlKey: 'wiertarki', path: '/c/wiertarki' };
    delete entry[field];
    expect(categories.safeParse([entry]).success).toBe(false);
  });
});
