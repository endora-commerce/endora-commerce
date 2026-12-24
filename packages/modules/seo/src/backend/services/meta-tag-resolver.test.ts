import { describe, expect, it } from 'vitest';
import type { CatalogCategoryRecord, CatalogProductRecord, CmsPageRecord } from '@endora-commerce/contracts';
import { buildRuleMeta, seoMetaAddress, walkSeoScopes } from './meta-tag-resolver.service.js';
import type { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';

/**
 * Unit-level coverage of the rule builder. The override + locale-fallback
 * paths require a DB row and are exercised by the contract test in
 * test/contract/seo/meta-override.test.ts.
 */

describe('buildRuleMeta', () => {
  // Feature 174: the rule builder reads the product's name and description as one string each;
  // the resolver hands it the effective texts at (C, L) (`effectiveTexts`, T121).
  it('derives the product rule from the Global texts', () => {
    const product = { name: 'Polska nazwa', description: 'Polski opis' } as unknown as CatalogProductRecord;
    const meta = buildRuleMeta('product', { product }, 'pl-PL');
    expect(meta.title).toBe('Polska nazwa');
    expect(meta.description).toBe('Polski opis');
    expect(meta.openGraph.title).toBe('Polska nazwa');
  });

  it('a product without a description derives an empty one', () => {
    const product = { name: 'Name', description: null } as unknown as CatalogProductRecord;
    expect(buildRuleMeta('product', { product }, 'de-DE').description).toBe('');
  });

  it('truncates an over-long title with an ellipsis', () => {
    const long = 'a'.repeat(120);
    const product = { name: long, description: 'short' } as unknown as CatalogProductRecord;
    const meta = buildRuleMeta('product', { product }, 'en-US');
    expect(meta.title.length).toBeLessThanOrEqual(60);
    expect(meta.title.endsWith('…')).toBe(true);
  });

  // Issue #2951 — a category has no description field, and the storefront serves no description it
  // did not get from an override: the derived one is empty, in every language, never an invented
  // English sentence.
  it('derives a category title from its name and an empty description, in every language', () => {
    const category = {
      name: { 'en-US': 'Widgets', 'pl-PL': 'Wiertła' },
    } as unknown as CatalogCategoryRecord;
    const pl = buildRuleMeta('category', { category }, 'pl-PL');
    expect(pl.title).toBe('Wiertła');
    expect(pl.description).toBe('');
    expect(pl.openGraph).toEqual({ title: 'Wiertła', description: '', image: null });
    expect(buildRuleMeta('category', { category }, 'en-US').description).toBe('');
  });

  // Issue #2951 — what the storefront serves for a CMS page without an override: the meta title in
  // the page's language, else the page's name in that language; the meta description in that
  // language, else none. Never another language's meta text.
  it('derives a CMS page from its texts in the requested language only', () => {
    const cmsPage = {
      name: 'Promo',
      metaTitle: { 'en-US': 'Promo EN' },
      metaDescription: { 'en-US': 'English description' },
      languages: ['en-US', 'pl-PL'],
      translations: { 'pl-PL': { name: 'Promocja' } },
    } as unknown as CmsPageRecord;
    const pl = buildRuleMeta('cms_page', { cmsPage }, 'pl-PL');
    expect(pl.title).toBe('Promocja');
    expect(pl.description).toBe('');
    expect(pl.openGraph).toEqual({ title: 'Promocja', description: '', image: null });
    const en = buildRuleMeta('cms_page', { cmsPage }, 'en-US');
    expect(en.title).toBe('Promo EN');
    expect(en.description).toBe('English description');
  });
});

/**
 * Feature 163 (T114, T117a), rewritten by 174 — the per-field walk channel × language →
 * channel → Global → derived, and the addressing rule of a request. The `[PG]` cases are in
 * `backend/test/contract/seo/product-meta-read-relaxed.test.ts` (route, scope refusals) and
 * `backend/test/integration/seo/product-meta-three-levels-migration.test.ts` (the table's shapes).
 */
const C1 = '00000000-0000-4000-8000-0000000000c1';
const C2 = '00000000-0000-4000-8000-0000000000c2';

function row(fields: Partial<SeoMetaOverride>): SeoMetaOverride {
  return { salesChannelId: null, locale: null, title: null, description: null, ogTitle: null, ogDescription: null, ogImageUrl: null, ...fields } as SeoMetaOverride;
}

const fallback = { title: 'Derived', description: 'Derived d', ogTitle: 'Derived og', ogDescription: 'Derived ogd', ogImageUrl: null };

// Feature 174 (FR-010) — C×L → C → Global → derived; a locale-only row is never read.
describe('walkSeoScopes', () => {
  const rows = [
    row({ salesChannelId: C1, locale: 'pl-PL', title: 'CxL' }),
    row({ salesChannelId: C1, title: 'C', description: 'C d' }),
    row({ title: 'G', description: 'G d', ogTitle: 'G og' }),
    row({ locale: 'pl-PL', ogDescription: 'language row' }),
    row({ salesChannelId: C2, locale: 'pl-PL', title: 'other channel' }),
  ];

  it('takes each field from the most specific row that sets it', () => {
    const walked = walkSeoScopes(rows, C1, 'pl-PL', fallback);
    expect(walked).toMatchObject({ title: 'CxL', description: 'C d', ogTitle: 'G og', ogDescription: 'Derived ogd' });
    expect(walked.sources).toEqual({
      title: 'set',
      description: 'inherited_channel',
      ogTitle: 'inherited_global',
      ogDescription: 'derived',
      ogImageUrl: 'derived',
    });
  });

  it('matches the language case-insensitively and never crosses languages or channels', () => {
    expect(walkSeoScopes(rows, C1, 'pl-pl', fallback).title).toBe('CxL');
    expect(walkSeoScopes(rows, C1, 'de-DE', fallback)).toMatchObject({ title: 'C', ogTitle: 'G og' });
    expect(walkSeoScopes(rows, null, 'pl-PL', fallback)).toMatchObject({ title: 'G', description: 'G d' });
    expect(walkSeoScopes([], C1, 'pl-PL', fallback)).toMatchObject(fallback);
  });
});

describe('walkSeoScopes — empty overrides (174, owner round 6)', () => {
  it('an empty override stops the fallback and yields the derived value', () => {
    const rows = [row({ salesChannelId: C1, locale: 'pl-PL', title: '' }), row({ title: 'G', description: '' })];
    const walked = walkSeoScopes(rows, C1, 'pl-PL', fallback);
    expect(walked.title).toBe(fallback.title);
    expect(walked.description).toBe(fallback.description);
    expect(walked.sources.title).toBe('set_empty');
    expect(walked.sources.description).toBe('set_empty');
  });

  it('reads a product Language-only row as nothing (FR-010)', () => {
    const walked = walkSeoScopes([row({ locale: 'pl-PL', title: 'language row' })], C1, 'pl-PL', fallback);
    expect(walked.title).toBe(fallback.title);
    expect(walked.sources.title).toBe('derived');
  });
});

/**
 * Issue #2687 — a category or CMS page is resolved with no channel and the request's language,
 * and its override rows always carry a language (`seoMetaAddress`). Since feature 174 the walk
 * only looked for a row with neither half there, so every such override was silently ignored.
 */
describe('walkSeoScopes — a category or CMS page language row (#2687)', () => {
  it('takes the row at the request language when no channel is named', () => {
    const rows = [
      row({ locale: 'pl-PL', title: 'PL title', description: 'PL d', ogTitle: 'PL og', ogDescription: 'PL ogd', ogImageUrl: '/pl.png' }),
      row({ locale: 'en-US', title: 'EN title' }),
    ];
    const walked = walkSeoScopes(rows, null, 'pl-PL', fallback);
    expect(walked).toMatchObject({
      title: 'PL title',
      description: 'PL d',
      ogTitle: 'PL og',
      ogDescription: 'PL ogd',
      ogImageUrl: '/pl.png',
    });
    expect(walked.sources).toEqual({
      title: 'set',
      description: 'set',
      ogTitle: 'set',
      ogDescription: 'set',
      ogImageUrl: 'set',
    });
    expect(walkSeoScopes(rows, null, 'en-us', fallback).title).toBe('EN title');
  });

  it('falls back to the derived value when the request language has no row — never to another language', () => {
    const rows = [row({ locale: 'en-US', title: 'EN title', ogImageUrl: '/en.png' })];
    const walked = walkSeoScopes(rows, null, 'pl-PL', fallback);
    expect(walked).toMatchObject(fallback);
    expect(walked.sources.title).toBe('derived');
    expect(walked.sources.ogImageUrl).toBe('derived');
  });

  it('a field the language row leaves unset falls back to the derived value', () => {
    const walked = walkSeoScopes([row({ locale: 'pl-PL', title: 'PL title' })], null, 'pl-PL', fallback);
    expect(walked).toMatchObject({ title: 'PL title', description: fallback.description, ogTitle: fallback.ogTitle });
    expect(walked.sources).toMatchObject({ title: 'set', description: 'derived', ogTitle: 'derived' });
  });

  it('an empty language-row value stops the walk and yields the derived value', () => {
    const walked = walkSeoScopes([row({ locale: 'pl-PL', title: '' })], null, 'pl-PL', fallback);
    expect(walked.title).toBe(fallback.title);
    expect(walked.sources.title).toBe('set_empty');
  });

  it('the language row wins over a row with neither half, which still answers below it', () => {
    const rows = [row({ title: 'G', description: 'G d' }), row({ locale: 'pl-PL', title: 'PL title' })];
    const walked = walkSeoScopes(rows, null, 'pl-PL', fallback);
    expect(walked).toMatchObject({ title: 'PL title', description: 'G d' });
    expect(walked.sources).toMatchObject({ title: 'set', description: 'inherited_global' });
  });

  it('leaves the product walk as it was: a channel request never reads a language-only row (FR-010)', () => {
    const rows = [row({ locale: 'pl-PL', title: 'language row' }), row({ salesChannelId: C1, description: 'C d' })];
    const walked = walkSeoScopes(rows, C1, 'pl-PL', fallback);
    expect(walked).toMatchObject({ title: fallback.title, description: 'C d' });
    expect(walked.sources).toMatchObject({ title: 'derived', description: 'inherited_channel' });
  });
});

describe('seoMetaAddress', () => {
  it('reads a product request naming neither half as the Global row (174, FR-010)', () => {
    expect(seoMetaAddress({ entityType: 'product', entityId: 'p' })).toEqual({
      entityType: 'product',
      entityId: 'p',
      channelId: null,
      locale: null,
    });
  });

  it('refuses a product Language-only address: there is no Language scope (174, FR-010)', () => {
    expect(() => seoMetaAddress({ entityType: 'product', entityId: 'p', locale: 'pl-PL' })).toThrow(
      expect.objectContaining({ statusCode: 422 }),
    );
  });

  it('keeps the en-US language row for a category or CMS page naming neither half', () => {
    expect(seoMetaAddress({ entityType: 'category', entityId: 'c' })).toMatchObject({ channelId: null, locale: 'en-US' });
  });

  it('keeps a channel row without a locale', () => {
    expect(seoMetaAddress({ entityType: 'product', entityId: 'p', channelId: C1 })).toMatchObject({ channelId: C1, locale: null });
  });

  it('refuses a channel on anything but a product', () => {
    expect(() => seoMetaAddress({ entityType: 'category', entityId: 'c', channelId: C1 })).toThrow(
      expect.objectContaining({ statusCode: 422 }),
    );
  });
});
