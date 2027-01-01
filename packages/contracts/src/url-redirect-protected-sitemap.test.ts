import { describe, expect, it } from 'vitest';
import { SITEMAP_FILE_NAME_RE } from './seo-sitemap.js';
import { PROTECTED_PATHS, PROTECTED_SITEMAP_FILE_RE, isProtectedPath, normalizeSource } from './url-redirect-matcher.js';

/**
 * `specs/217-sitemap-index/` T055: the sitemap's files answer at the storefront's root
 * (`/sitemap-<type>-<n>.xml`, rewritten to `/seo-sitemaps/:file`), so no URL redirect rule may
 * name them and the matcher never matches them, as for `/sitemap.xml`.
 */
const exact = { matchType: 'exact', queryHandling: 'ignore', caseSensitive: false } as const;

describe('the sitemap files are protected paths', () => {
  it('refuses a rule on a sitemap file or on the internal route', () => {
    for (const source of ['/sitemap-products-3.xml', '/sitemap-pages.xml', '/Sitemap-Blog-1.xml', '/seo-sitemaps', '/seo-sitemaps/x']) {
      expect(normalizeSource(source, exact), source).toMatchObject({ ok: false, problem: { code: 'URL_REDIRECT_SOURCE_PROTECTED' } });
    }
    expect(PROTECTED_PATHS).toContain('/seo-sitemaps');
  });

  it('leaves near names alone: another extension, a nested path, a bad part', () => {
    for (const source of ['/sitemap-products.html', '/a/sitemap-products-1.xml', '/sitemap-products-0.xml', '/sitemaps']) {
      expect(normalizeSource(source, exact).ok, source).toBe(true);
    }
    expect(isProtectedPath(['blog', 'sitemap-products-1.xml'])).toBe(false);
    // The matcher asks the same question of every request path.
    expect(isProtectedPath(['sitemap-products-1.xml'])).toBe(true);
  });

  it('spells the file name rule of `SITEMAP_FILE_NAME_RE`, which the matcher may not import', () => {
    expect(PROTECTED_SITEMAP_FILE_RE.source).toBe(SITEMAP_FILE_NAME_RE.source);
    expect(PROTECTED_SITEMAP_FILE_RE.flags).toBe(SITEMAP_FILE_NAME_RE.flags);
  });
});
