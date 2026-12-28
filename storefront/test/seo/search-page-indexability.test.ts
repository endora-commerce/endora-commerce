import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelUrlLanguage } from '@endora-commerce/contracts';
import type { UrlLanguageState } from '../../lib/i18n/locale-path';

/**
 * `specs/217-sitemap-index/` T050a (owner ruling OQ-13, FR-018): search pages are never listed in
 * the sitemap, so the search page asks not to be indexed, with or without a query, and declares no
 * canonical and no language alternates (never a `noindex` beside a canonical). The answer is a
 * constant of the page, not a setting.
 */

const server: { urlState: UrlLanguageState } = { urlState: { languages: [], aliases: [], current: 'pl-PL' } };
vi.mock('../../lib/server-context', () => ({
  getServerContext: vi.fn(async () => ({ urlState: server.urlState, ctx: {}, locale: server.urlState.current })),
}));

const { generateMetadata } = await import('../../app/(catalog)/search/page');
const { SITEMAP_STATIC_ROUTES } = await import('../../lib/seo/sitemap-routes');
const { LLMS_TXT_PAGE_TITLES } = await import('../../lib/seo/llms-txt-base');

const plEn: ChannelUrlLanguage[] = [
  { languageCode: 'pl-PL', prefix: 'pl', prefixed: false, isDefault: true },
  { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
];

beforeEach(() => {
  server.urlState = { languages: plEn, aliases: [], current: 'pl-PL' };
});

type MetadataArgs = Parameters<typeof generateMetadata>;

async function metadataFor(query: Record<string, string>, current: string) {
  server.urlState = { languages: plEn, aliases: [], current };
  const args = [{ searchParams: Promise.resolve(query) }] as unknown as MetadataArgs;
  return generateMetadata(...args);
}

describe('the search page’s metadata', () => {
  it.each([
    ['the bare page, default language', {}, 'pl-PL'],
    ['with a query, default language', { q: 'drill' }, 'pl-PL'],
    ['the bare page, prefixed language', {}, 'en-US'],
    ['with a query, prefixed language', { q: 'drill' }, 'en-US'],
  ])('%s: noindex, follow, no canonical, no alternates', async (_label, query, current) => {
    const metadata = await metadataFor(query, current);
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(metadata.alternates).toBeUndefined();
  });

  it('is written as a literal the indexability check can read, not read from a setting', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../../app/(catalog)/search/page.tsx'), 'utf8');
    expect(source).toMatch(/robots: \{ index: false, follow: true \}/);
    expect(source).not.toContain('localizedAlternates');
    expect(source).not.toMatch(/canonical:/);
  });
});

describe('search in the sitemap and llms.txt', () => {
  it('the storefront’s fixed pages are exactly home, catalogue and contact', () => {
    expect(SITEMAP_STATIC_ROUTES).toEqual(['/', '/catalog', '/kontakt']);
  });

  it('llms.txt names no search page', () => {
    expect(Object.hasOwn(LLMS_TXT_PAGE_TITLES, '/search')).toBe(false);
  });
});
