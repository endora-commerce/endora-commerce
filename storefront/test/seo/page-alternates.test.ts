import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Metadata } from 'next';
import type { ChannelUrlLanguage } from '@endora-commerce/contracts';
import type { UrlLanguageState } from '../../lib/i18n/locale-path';
import { resolvedAddresses } from './resolved-head';

/**
 * Feature 167 (US5, FR-030, url-shape §8) — every indexable page declares its canonical
 * under the current language's prefix, one `hreflang` alternate per channel language
 * and `x-default` → the unprefixed URL. Pages whose path is the same in every language
 * do it through `localizedAlternates`; the product page through the backend's `paths`
 * (`pdp-redirect.test.ts`). Cart, checkout and account pages declare none.
 *
 * Rendering each page's metadata would stand up every read it makes; the helper is
 * held here by behaviour, and the pages by their source (as `pdp-redirect.test.ts`
 * holds the product page).
 */

const server: { urlState: UrlLanguageState } = { urlState: { languages: [], aliases: [], current: 'pl-PL' } };
vi.mock('../../lib/server-context', () => ({ getServerContext: vi.fn(async () => ({ urlState: server.urlState })) }));

const { localizedAlternates } = await import('../../lib/i18n/navigation');

const plEn = (on: boolean): ChannelUrlLanguage[] => [
  { languageCode: 'pl-PL', prefix: 'pl', prefixed: on, isDefault: true },
  { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
];

beforeEach(() => {
  server.urlState = { languages: plEn(true), aliases: [], current: 'pl-PL' };
});

describe('localizedAlternates', () => {
  it('setting on (US5 #1)', async () => {
    expect(await localizedAlternates('/c/narzedzia')).toEqual({
      canonical: '/pl/c/narzedzia',
      languages: { 'pl-PL': '/pl/c/narzedzia', 'en-US': '/en/c/narzedzia', 'x-default': '/c/narzedzia' },
    });
  });

  it('setting off (US5 #2)', async () => {
    server.urlState = { languages: plEn(false), aliases: [], current: 'pl-PL' };
    expect(await localizedAlternates('/c/narzedzia')).toEqual({
      canonical: '/c/narzedzia',
      languages: { 'pl-PL': '/c/narzedzia', 'en-US': '/en/c/narzedzia', 'x-default': '/c/narzedzia' },
    });
  });

  it('the canonical of an English page is English', async () => {
    server.urlState = { languages: plEn(true), aliases: [], current: 'en-US' };
    expect((await localizedAlternates('/')).canonical).toBe('/en');
  });

  it('without URL languages: the logical path and no alternates', async () => {
    server.urlState = { languages: [], aliases: [], current: 'pl-PL' };
    expect(await localizedAlternates('/blog')).toEqual({ canonical: '/blog' });
  });
});

describe('which pages declare localized alternates', () => {
  const app = resolve(import.meta.dirname, '../../app');
  const source = (path: string): string => readFileSync(resolve(app, path), 'utf8');

  it.each([
    'page.tsx',
    '(catalog)/catalog/page.tsx',
    '(content)/[...slug]/page.tsx',
    'blog/[[...slug]]/page.tsx',
    'kontakt/page.tsx',
  ])('%s computes its alternates with localizedAlternates', (path) => {
    const text = source(path);
    expect(text).toContain('localizedAlternates(');
    // Every canonical it declares is the localized one.
    expect(text).not.toMatch(/alternates: \{ canonical: (?!alternates\.canonical)/);
  });

  // Feature 214 — a category's key is per channel language, so its page declares the backend's
  // `paths` (`category-page-metadata.test.tsx`), as the product page does.
  it('(catalog)/c/[slug]/page.tsx declares the resolve\'s paths', () => {
    const text = source('(catalog)/c/[slug]/page.tsx');
    expect(text).not.toContain('localizedAlternates(');
    // Spec 221 — page N ≥ 2 of the plain series appends `?page=N` to the resolve's canonical (FR-020).
    expect(text).toMatch(/ownCanonical = listingPageCanonical\(resolution\.paths\.canonical,/);
    // Spec 220 — through `resolvePageHead`, which keeps it unless the category's directives decide.
    expect(text).toMatch(/pageHeadMetadata\(\{ canonical: ownCanonical, languages \}/);
    expect(text).toMatch(/canonical: pageHead\.alternates\.canonical,/);
  });

  it('(catalog)/c/[slug]/[landing]/page.tsx declares the resolve\'s canonical', () => {
    const text = source('(catalog)/c/[slug]/[landing]/page.tsx');
    expect(text).not.toContain('localizedAlternates(');
    // Spec 221 — page N ≥ 2 of the plain series appends `?page=N` to it (FR-020, FR-026).
    expect(text.match(/canonical = /g)).toHaveLength(1);
    expect(text).toContain('canonical = listingPageCanonical(landing.paths.canonical,');
  });

  it('the product page publishes the backend x-default with its alternates', () => {
    expect(readFileSync(resolve(app, '(catalog)/p/[slug]/resolution.ts'), 'utf8')).toContain("'x-default': paths.xDefault");
  });

  it.each(['(commerce)/cart/page.tsx', '(commerce)/checkout/page.tsx', '(account)/account/page.tsx'])(
    '%s declares no alternates',
    (path) => {
      const text = source(path);
      expect(text).not.toContain('localizedAlternates(');
      expect(text).not.toMatch(/alternates:\s*\{/);
    },
  );
});

/**
 * Every canonical, alternate and `og:url` a route declares is a path; the root layout's
 * `metadataBase` is the channel's storefront origin, the one its sitemap lists. So on a channel
 * served from its own host, the resolved head names that host and the sitemap entry for the same
 * page is the same address. An absolute canonical an operator typed is left as written.
 */
describe('the resolved head on a channel with its own storefront origin', () => {
  const product: Metadata = {
    alternates: {
      canonical: '/pl/p/demo-drills-x',
      languages: { 'pl-PL': '/pl/p/demo-drills-x', 'en-US': '/en/p/demo-drills-x', 'x-default': '/p/demo-drills-x' },
    },
    openGraph: { url: '/pl/p/demo-drills-x' },
  };

  it('names the channel host in the canonical, every alternate and og:url', async () => {
    const head = await resolvedAddresses(product, new URL('http://vip.localhost:3000'));
    expect(head.canonical).toBe('http://vip.localhost:3000/pl/p/demo-drills-x');
    expect(head.languages).toEqual({
      'pl-PL': 'http://vip.localhost:3000/pl/p/demo-drills-x',
      'en-US': 'http://vip.localhost:3000/en/p/demo-drills-x',
      'x-default': 'http://vip.localhost:3000/p/demo-drills-x',
    });
    expect(head.ogUrl).toBe('http://vip.localhost:3000/pl/p/demo-drills-x');
  });

  it('two channels on two hosts: each canonical equals that channel’s sitemap entry for the product', async () => {
    // The sitemap stamps `configuredStorefrontOrigin` on the localized path; the storefront's
    // `metadataBase` is the same value, served as `storefrontOrigin` (the backend half is
    // `backend/test/contract/seo/sitemap-page-origin-parity.contract.test.ts`).
    for (const origin of ['https://a.example.com', 'http://b.localhost:3000']) {
      const sitemapEntry = new URL('/pl/p/demo-drills-x', origin).toString();
      expect((await resolvedAddresses(product, new URL(origin))).canonical).toBe(sitemapEntry);
    }
  });

  it('keeps an absolute canonical an operator typed as written', async () => {
    const typed: Metadata = { alternates: { canonical: 'https://elsewhere.example.org/landing' } };
    expect((await resolvedAddresses(typed, new URL('http://vip.localhost:3000'))).canonical).toBe(
      'https://elsewhere.example.org/landing',
    );
  });
});
