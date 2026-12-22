import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS,
  NEWSLETTER_STOREFRONT_CACHE_TAGS,
  type CmsContentChange,
} from './storefront-cache-tags.js';

describe('NEWSLETTER_STOREFRONT_CACHE_TAGS (specs/196-newsletter-consents/ T003)', () => {
  it('names the public consent-definitions read', () => {
    expect(NEWSLETTER_STOREFRONT_CACHE_TAGS.consents).toBe('newsletter:consents');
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

describe('FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS (specs/218-filter-landing-pages/ T005)', () => {
  it('names every landing read and one category\'s', () => {
    expect(FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.all).toBe('filter-landing-pages');
    expect(FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS.category('22222222-2222-4222-8222-222222222222')).toBe(
      'filter-landing-pages:category:22222222-2222-4222-8222-222222222222',
    );
  });
});
