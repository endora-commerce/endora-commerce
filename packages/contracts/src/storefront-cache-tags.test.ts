import { describe, expect, it } from 'vitest';
import { NEWSLETTER_STOREFRONT_CACHE_TAGS } from './storefront-cache-tags.js';

describe('NEWSLETTER_STOREFRONT_CACHE_TAGS (specs/196-newsletter-consents/ T003)', () => {
  it('names the public consent-definitions read', () => {
    expect(NEWSLETTER_STOREFRONT_CACHE_TAGS.consents).toBe('newsletter:consents');
  });
});
