import { describe, expect, it } from 'vitest';
import { categoryNodeSchema, productDetailSchema } from './catalog.js';
import { categoryLogicalPath } from './category-url-keys.js';

/**
 * Feature 214 (`specs/214-category-url-keys/` T005, T006; `contracts/storefront-api.md` §3) — the
 * storefront read shapes **add** `urlKey` (the effective key at the request's channel and language)
 * and keep `slug` as the Global key. No path travels on the wire: a consumer builds the link with
 * `categoryLogicalPath(urlKey)`.
 */

const ID = '00000000-0000-4000-8000-0000000000a1';
const CHILD = '00000000-0000-4000-8000-0000000000a2';

const node = {
  id: ID,
  name: 'Drills',
  slug: 'drills',
  urlKey: 'wiertarki',
  sortOrder: 0,
  productCount: 2,
  children: [{ id: CHILD, name: 'Cordless', slug: 'cordless', urlKey: 'cordless', sortOrder: 0, productCount: 1, children: [] }],
};

describe('categoryNodeSchema — slug stays the Global key, urlKey is added', () => {
  it('accepts a node with slug and urlKey, and keeps the two distinct', () => {
    const parsed = categoryNodeSchema.parse(node);
    expect(parsed.slug).toBe('drills');
    expect(parsed.urlKey).toBe('wiertarki');
    expect(parsed.children[0]!.urlKey).toBe('cordless');
  });

  it('carries no path: one sent is not part of the shape', () => {
    const parsed = categoryNodeSchema.parse({ ...node, path: '/c/wiertarki' });
    expect(parsed).not.toHaveProperty('path');
  });

  it.each(['urlKey', 'slug'] as const)('requires %s', (field) => {
    const { [field]: _dropped, ...rest } = node;
    expect(categoryNodeSchema.safeParse(rest).success).toBe(false);
  });

  it('requires urlKey on every child too', () => {
    const { urlKey: _u, ...child } = node.children[0]!;
    expect(categoryNodeSchema.safeParse({ ...node, children: [child] }).success).toBe(false);
  });

  it('the link is built from urlKey with categoryLogicalPath', () => {
    expect(categoryLogicalPath(categoryNodeSchema.parse({ ...node, urlKey: 'wiertarki udarowe' }).urlKey)).toBe('/c/wiertarki%20udarowe');
  });
});

describe('productDetailSchema.categories[] — urlKey beside slug', () => {
  const categories = productDetailSchema.shape.categories;

  it('accepts slug and urlKey, and carries no path', () => {
    expect(categories.parse([{ id: ID, name: 'Drills', slug: 'drills', urlKey: 'wiertarki', path: '/c/wiertarki' }])).toEqual([
      { id: ID, name: 'Drills', slug: 'drills', urlKey: 'wiertarki' },
    ]);
  });

  it('requires urlKey', () => {
    expect(categories.safeParse([{ id: ID, name: 'Drills', slug: 'drills' }]).success).toBe(false);
  });
});
