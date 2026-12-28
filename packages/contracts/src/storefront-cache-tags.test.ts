import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS,
  NEWSLETTER_STOREFRONT_CACHE_TAGS,
  PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS,
  SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS,
  type CmsContentChange,
} from './storefront-cache-tags.js';

describe('NEWSLETTER_STOREFRONT_CACHE_TAGS (specs/196-newsletter-consents/ T003)', () => {
  it('names the public consent-definitions read', () => {
    expect(NEWSLETTER_STOREFRONT_CACHE_TAGS.consents).toBe('newsletter:consents');
  });
});

describe('PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS (specs/215-product-reviews/ T006)', () => {
  it('names the product, listing and module-wide reads, within what Next keeps', () => {
    const productId = '33333333-3333-4333-8333-333333333333';
    const tags = PRODUCT_REVIEWS_STOREFRONT_CACHE_TAGS;
    expect(tags.product(productId)).toBe(`product_reviews:product:${productId}`);
    expect(tags.summaries).toBe('product_reviews:summaries');
    expect(tags.all).toBe('product_reviews:all');
    expect(tags.maxLength).toBe(256);
    for (const tag of [tags.product(productId), tags.summaries, tags.all]) {
      expect(tag.length).toBeLessThanOrEqual(tags.maxLength);
    }
  });
});

describe('CmsContentChange (specs/213-url-redirects/ T089a)', () => {
  type PageChange = Extract<CmsContentChange, { kind: 'page' }>;

  it('lets a page change name the ids of the pages it wrote, optionally', () => {
    const named: CmsContentChange = { kind: 'page', slugs: ['about'], pageIds: ['11111111-1111-4111-8111-111111111111'] };
    const unnamed: CmsContentChange = { kind: 'page', slugs: ['about'] };
    expect(named.kind === 'page' ? named.pageIds : null).toEqual(['11111111-1111-4111-8111-111111111111']);
    expect(unnamed.kind === 'page' ? unnamed.pageIds : null).toBeUndefined();
    expectTypeOf<PageChange['pageIds']>().toEqualTypeOf<readonly string[] | undefined>();
  });

  it('names page ids on the page variant only', () => {
    type Others = Exclude<CmsContentChange, { kind: 'page' }>;
    expectTypeOf<Extract<keyof Others, 'pageIds'>>().toEqualTypeOf<never>();
  });
});

describe('SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS (specs/220-page-robots-canonical/ T004b)', () => {
  it('names one page directives read per entity type and id', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity('product', id)).toBe(`seo:directives:product:${id}`);
    expect(SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity('category', id)).toBe(`seo:directives:category:${id}`);
    expect(SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity('cms_page', id)).toBe(`seo:directives:cms_page:${id}`);
  });
});

describe('FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS (specs/218-filter-landing-pages/ T005)', () => {
  it('names every landing read and one category\'s', () => {
    expect(FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.all).toBe('filter-landing-pages');
    expect(FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.category('22222222-2222-4222-8222-222222222222')).toBe(
      'filter-landing-pages:category:22222222-2222-4222-8222-222222222222',
    );
  });
});
