import { describe, expect, it, vi } from 'vitest';
import * as contract from './seo-sitemap.js';
import {
  latestModified,
  sitemapChannelUrlFacts,
  SITEMAP_FILE_NAME_RE,
  SITEMAP_TYPE_RE,
  createSitemapChangeRelay,
  renderSitemapIndex,
  sitemapManifestSchema,
} from './seo-sitemap.js';
import { channelUrlLanguages } from './storefront-language-path.js';

/** `specs/217-sitemap-index/tasks.md` T003. */

const FILE = {
  name: 'sitemap-products-1.xml',
  type: 'products',
  part: 1,
  url: 'https://shop.example.com/sitemap-products-1.xml',
  lastModified: '2026-12-17T10:02:11.000Z',
  urlCount: 3,
};
const MANIFEST = {
  state: 'ready',
  hostCheck: 'ok',
  pagesUrlCount: 2,
  origin: 'https://shop.example.com',
  indexUrl: 'https://shop.example.com/sitemap.xml',
  files: [FILE],
};

describe('sitemap names', () => {
  it.each(['sitemap-products-12.xml', 'sitemap-pages.xml', 'sitemap-cms-1.xml'])('accepts %s', (name) => {
    expect(SITEMAP_FILE_NAME_RE.test(name)).toBe(true);
  });
  it.each(['sitemap-Products-1.xml', 'sitemap-products-0.xml', 'sitemap-pro_ducts-1.xml', '../x.xml', 'sitemap-products-1.xml\n'])(
    'refuses %j',
    (name) => {
      expect(SITEMAP_FILE_NAME_RE.test(name)).toBe(false);
    },
  );
  it('holds a type to lower-case letters and digits, 2 to 24 long', () => {
    expect(['products', 'b2', 'a'.repeat(24)].every((type) => SITEMAP_TYPE_RE.test(type))).toBe(true);
    expect(['p', '2b', 'Products', 'pro-ducts', 'a'.repeat(25)].some((type) => SITEMAP_TYPE_RE.test(type))).toBe(false);
  });
});

describe('sitemapManifestSchema', () => {
  it.each(['ready', 'pending'])('accepts state %s', (state) => {
    expect(sitemapManifestSchema.safeParse({ ...MANIFEST, state }).success).toBe(true);
  });
  it.each(['closed', 'noindex', 'origin_unconfigured'])('accepts none with reason %s', (reason) => {
    expect(sitemapManifestSchema.safeParse({ ...MANIFEST, state: 'none', reason, files: [] }).success).toBe(true);
  });
  it('refuses a file above the protocol limit of 50 000 URLs', () => {
    const withCount = (urlCount: number) => ({ ...MANIFEST, files: [{ ...FILE, urlCount }] });
    expect(sitemapManifestSchema.safeParse(withCount(50_000)).success).toBe(true);
    expect(sitemapManifestSchema.safeParse(withCount(50_001)).success).toBe(false);
  });
});

describe('renderSitemapIndex', () => {
  it('writes the namespace, escapes the address and omits an absent lastmod', () => {
    expect(
      renderSitemapIndex([
        { url: 'https://shop.example.com/a.xml?x=1&y=<2>' },
        { url: FILE.url, lastModified: '2026-12-17T10:02:11.345Z' },
      ]),
    ).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
        '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
        '  <sitemap><loc>https://shop.example.com/a.xml?x=1&amp;y=&lt;2&gt;</loc></sitemap>\n' +
        '  <sitemap><loc>https://shop.example.com/sitemap-products-1.xml</loc><lastmod>2026-12-17T10:02:11Z</lastmod></sitemap>\n' +
        '</sitemapindex>\n',
    );
  });
  it('refuses an empty list: an index naming no sitemap is invalid', () => {
    expect(() => renderSitemapIndex([])).toThrow(/at least one/);
  });
});

describe('createSitemapChangeRelay', () => {
  const change = { salesChannelIds: null, entityIds: ['a'] };
  it('says nothing before connect, reaches the connected function after, and refuses a second one', () => {
    const relay = createSitemapChangeRelay();
    expect(() => relay.notify(change)).not.toThrow();
    const first = vi.fn();
    const second = vi.fn();
    relay.connect(first);
    expect(first).not.toHaveBeenCalled();
    expect(() => relay.connect(second)).toThrow(/already connected/);
    relay.notify(change);
    expect(first).toHaveBeenCalledExactlyOnceWith(change);
    expect(second).not.toHaveBeenCalled();
  });
});

describe('the contract holds no list (FR-081)', () => {
  it('exports no list of types or of events', () => {
    expect(Object.entries(contract).filter(([, value]) => Array.isArray(value) || value instanceof Set)).toEqual([]);
  });
});

describe('what a source builds its answers with', () => {
  it('gives the page-address builders the channel facts back', () => {
    const facts = { languages: ['pl-PL', 'en-US'], defaultLanguage: 'pl-PL', prefixDefaultLanguage: false };
    for (const prefixDefaultLanguage of [false, true]) {
      const languages = channelUrlLanguages({ ...facts, prefixDefaultLanguage }).map((l) => ({
        languageCode: l.languageCode,
        prefix: l.prefixed ? l.prefix : null,
      }));
      expect(sitemapChannelUrlFacts({ id: 'c', code: 'c', languages, defaultLanguage: 'pl-PL' })).toEqual({ ...facts, prefixDefaultLanguage });
    }
  });

  it('takes the latest known time, and none when none is known', () => {
    expect(latestModified('2026-01-01T00:00:00Z', null, new Date('2026-01-03T00:00:00Z'), undefined)).toEqual(new Date('2026-01-03T00:00:00Z'));
    expect(latestModified(null, undefined)).toBeNull();
  });
});
